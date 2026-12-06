// Native macOS interactive PTY addon via POSIX forkpty() + Node-API threadsafe callbacks.
// Zero node-gyp / node-pty dependency; compiled directly with clang++ alongside pong_haptics.node.
#define NAPI_VERSION 8
#include <node_api.h>

#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/wait.h>
#include <unistd.h>
#include <util.h>

#include <atomic>
#include <deque>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

extern char** environ;

static constexpr size_t MAX_PENDING_WRITE_BYTES = 1024 * 1024;
static constexpr size_t TSFN_MAX_QUEUE = 256;

struct PtySession {
  int id{0};
  pid_t pid{-1};
  int masterFd{-1};
  int wakePipe[2]{-1, -1};
  bool reaped{false};
  std::atomic<bool> closed{false};
  std::mutex ioMu;
  std::string pendingWrite;
  napi_threadsafe_function onDataTsfn{nullptr};
  napi_threadsafe_function onExitTsfn{nullptr};
};

struct DataEvent {
  int id;
  std::vector<uint8_t> bytes;
};

struct ExitEvent {
  int id;
  int code;
};

static std::mutex g_mutex;
static std::map<int, std::shared_ptr<PtySession>> g_sessions;
static int g_nextId = 1;

static void CallOnData(napi_env env, napi_value js_cb, void* /*ctx*/, void* raw) {
  DataEvent* ev = static_cast<DataEvent*>(raw);
  if (env != nullptr && js_cb != nullptr) {
    napi_value undefined, args[2];
    napi_get_undefined(env, &undefined);
    napi_create_int32(env, ev->id, &args[0]);
    void* bufPtr = nullptr;
    napi_create_buffer_copy(env, ev->bytes.size(), ev->bytes.data(), &bufPtr, &args[1]);
    napi_call_function(env, undefined, js_cb, 2, args, nullptr);
  }
  delete ev;
}

static void CallOnExit(napi_env env, napi_value js_cb, void* /*ctx*/, void* raw) {
  ExitEvent* ev = static_cast<ExitEvent*>(raw);
  if (env != nullptr && js_cb != nullptr) {
    napi_value undefined, args[2];
    napi_get_undefined(env, &undefined);
    napi_create_int32(env, ev->id, &args[0]);
    napi_create_int32(env, ev->code, &args[1]);
    napi_call_function(env, undefined, js_cb, 2, args, nullptr);
  }
  delete ev;
}

static void WakeReaderLocked(PtySession& s) {
  if (s.wakePipe[1] >= 0) {
    const char b = 'w';
    (void)write(s.wakePipe[1], &b, 1);
  }
}

static void ReaderLoop(std::shared_ptr<PtySession> s) {
  uint8_t buf[8192];

  while (!s->closed.load()) {
    int mfd = -1;
    int wfd = -1;
    bool hasPendingWrite = false;
    {
      std::lock_guard<std::mutex> ioLock(s->ioMu);
      mfd = s->masterFd;
      wfd = s->wakePipe[0];
      hasPendingWrite = !s->pendingWrite.empty();
    }
    if (mfd < 0) break;

    struct pollfd fds[2];
    fds[0].fd = mfd;
    fds[0].events = POLLIN | POLLHUP | (hasPendingWrite ? POLLOUT : 0);
    fds[0].revents = 0;
    fds[1].fd = wfd;
    fds[1].events = wfd >= 0 ? POLLIN : 0;
    fds[1].revents = 0;

    int ready = poll(fds, wfd >= 0 ? 2 : 1, 250);
    if (ready < 0) {
      if (errno == EINTR) continue;
      break;
    }
    if (ready == 0) continue;

    if (wfd >= 0 && (fds[1].revents & POLLIN)) {
      char drain[64];
      while (read(wfd, drain, sizeof(drain)) > 0) {}
      if (s->closed.load()) break;
    }

    if (fds[0].revents & POLLOUT) {
      std::lock_guard<std::mutex> ioLock(s->ioMu);
      while (s->masterFd >= 0 && !s->pendingWrite.empty()) {
        ssize_t w = write(s->masterFd, s->pendingWrite.data(), s->pendingWrite.size());
        if (w > 0) {
          s->pendingWrite.erase(0, static_cast<size_t>(w));
        } else if (w < 0 && errno == EINTR) {
          continue;
        } else {
          break;
        }
      }
    }

    if (fds[0].revents & (POLLIN | POLLHUP | POLLERR)) {
      ssize_t n = 0;
      {
        std::lock_guard<std::mutex> ioLock(s->ioMu);
        if (s->masterFd < 0) break;
        n = read(s->masterFd, buf, sizeof(buf));
      }
      if (n > 0) {
        if (s->onDataTsfn != nullptr && !s->closed.load()) {
          auto* ev = new DataEvent{s->id, std::vector<uint8_t>(buf, buf + n)};
          if (napi_call_threadsafe_function(s->onDataTsfn, ev, napi_tsfn_blocking) != napi_ok) {
            delete ev;
          }
        }
      } else if (n == 0 || (n < 0 && errno != EAGAIN && errno != EINTR)) {
        break;
      }
    }
  }

  s->closed.store(true);

  int status = 0;
  int exitCode = 0;
  pid_t waited = 0;
  pid_t childPid = -1;
  {
    std::lock_guard<std::mutex> ioLock(s->ioMu);
    childPid = s->pid;
  }

  if (childPid > 0) {
    for (int attempt = 0; attempt < 20; ++attempt) {
      waited = waitpid(childPid, &status, WNOHANG);
      if (waited != 0) break;
      usleep(20000);
    }
    if (waited == 0) {
      std::lock_guard<std::mutex> ioLock(s->ioMu);
      if (!s->reaped && s->pid > 0) {
        kill(-s->pid, SIGKILL);
        kill(s->pid, SIGKILL);
      }
      waited = waitpid(childPid, &status, 0);
    }
    if (waited > 0) {
      if (WIFEXITED(status)) exitCode = WEXITSTATUS(status);
      else if (WIFSIGNALED(status)) exitCode = 128 + WTERMSIG(status);
    }
  }

  {
    std::lock_guard<std::mutex> mapLock(g_mutex);
    g_sessions.erase(s->id);
  }
  {
    std::lock_guard<std::mutex> ioLock(s->ioMu);
    s->reaped = true;
    s->pid = -1;
    s->pendingWrite.clear();
    if (s->masterFd >= 0) {
      close(s->masterFd);
      s->masterFd = -1;
    }
    if (s->wakePipe[0] >= 0) {
      close(s->wakePipe[0]);
      s->wakePipe[0] = -1;
    }
    if (s->wakePipe[1] >= 0) {
      close(s->wakePipe[1]);
      s->wakePipe[1] = -1;
    }
  }

  if (s->onExitTsfn != nullptr) {
    auto* ev = new ExitEvent{s->id, exitCode};
    if (napi_call_threadsafe_function(s->onExitTsfn, ev, napi_tsfn_nonblocking) != napi_ok) {
      delete ev;
    }
  }

  if (s->onDataTsfn != nullptr) napi_release_threadsafe_function(s->onDataTsfn, napi_tsfn_release);
  if (s->onExitTsfn != nullptr) napi_release_threadsafe_function(s->onExitTsfn, napi_tsfn_release);
}

static std::string GetStringProp(napi_env env, napi_value obj, const char* key, const char* fallback) {
  bool has = false;
  if (napi_has_named_property(env, obj, key, &has) != napi_ok || !has) return fallback;
  napi_value val;
  if (napi_get_named_property(env, obj, key, &val) != napi_ok) return fallback;
  napi_valuetype type;
  if (napi_typeof(env, val, &type) != napi_ok || type != napi_string) return fallback;
  size_t len = 0;
  if (napi_get_value_string_utf8(env, val, nullptr, 0, &len) != napi_ok) return fallback;
  std::string out(len, '\0');
  if (napi_get_value_string_utf8(env, val, out.data(), len + 1, &len) != napi_ok) return fallback;
  return out;
}

static int GetIntProp(napi_env env, napi_value obj, const char* key, int fallback) {
  bool has = false;
  if (napi_has_named_property(env, obj, key, &has) != napi_ok || !has) return fallback;
  napi_value val;
  if (napi_get_named_property(env, obj, key, &val) != napi_ok) return fallback;
  int32_t out = fallback;
  if (napi_get_value_int32(env, val, &out) != napi_ok) return fallback;
  return out;
}

static std::vector<std::string> BuildChildEnv(const std::string& pathEnv) {
  std::map<std::string, std::string> envMap;
  if (environ != nullptr) {
    for (char** p = environ; *p != nullptr; ++p) {
      const char* eq = strchr(*p, '=');
      if (!eq) continue;
      envMap[std::string(*p, static_cast<size_t>(eq - *p))] = std::string(eq + 1);
    }
  }
  envMap["TERM"] = "xterm-256color";
  envMap["COLORTERM"] = "truecolor";
  envMap["TERM_PROGRAM"] = "Pong";
  if (!pathEnv.empty()) {
    envMap["PATH"] = pathEnv;
  }
  std::vector<std::string> entries;
  entries.reserve(envMap.size());
  for (const auto& kv : envMap) {
    entries.push_back(kv.first + "=" + kv.second);
  }
  return entries;
}

static napi_value Spawn(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value args[3];
  if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc < 3) {
    napi_throw_error(env, nullptr, "spawn(options, onData, onExit) requires 3 arguments");
    return nullptr;
  }

  std::string shell = GetStringProp(env, args[0], "shell", "/bin/zsh");
  std::string cwd = GetStringProp(env, args[0], "cwd", "/tmp");
  std::string pathEnv = GetStringProp(env, args[0], "path", "");
  int cols = GetIntProp(env, args[0], "cols", 100);
  int rows = GetIntProp(env, args[0], "rows", 28);
  if (cols < 10) cols = 10;
  if (rows < 4) rows = 4;

  // Prepare argv, envp, and signal mask BEFORE forkpty() so the child performs zero heap allocations.
  const char* shellName = strrchr(shell.c_str(), '/');
  std::string loginArg0 = std::string("-") + (shellName ? (shellName + 1) : shell.c_str());
  std::vector<std::string> envStorage = BuildChildEnv(pathEnv);
  std::vector<char*> envp;
  envp.reserve(envStorage.size() + 1);
  for (auto& s : envStorage) envp.push_back(s.data());
  envp.push_back(nullptr);
  char* argv[2] = { loginArg0.data(), nullptr };
  const char* shellPath = shell.c_str();
  const char* cwdPath = cwd.empty() ? nullptr : cwd.c_str();

  struct winsize ws;
  memset(&ws, 0, sizeof(ws));
  ws.ws_col = static_cast<unsigned short>(cols);
  ws.ws_row = static_cast<unsigned short>(rows);

  int masterFd = -1;
  pid_t pid = forkpty(&masterFd, nullptr, nullptr, &ws);
  if (pid < 0) {
    napi_throw_error(env, nullptr, "forkpty failed");
    return nullptr;
  }

  if (pid == 0) {
    sigset_t emptyMask;
    sigemptyset(&emptyMask);
    sigprocmask(SIG_SETMASK, &emptyMask, nullptr);
    signal(SIGPIPE, SIG_DFL);
    signal(SIGINT, SIG_DFL);
    signal(SIGQUIT, SIG_DFL);
    signal(SIGTERM, SIG_DFL);
    signal(SIGCHLD, SIG_DFL);

    if (cwdPath != nullptr && chdir(cwdPath) != 0) {
      _exit(126);
    }
    execve(shellPath, argv, envp.data());
    _exit(127);
  }

  int flags = fcntl(masterFd, F_GETFL, 0);
  if (flags >= 0) fcntl(masterFd, F_SETFL, flags | O_NONBLOCK);
  fcntl(masterFd, F_SETFD, FD_CLOEXEC);

  auto session = std::make_shared<PtySession>();
  session->pid = pid;
  session->masterFd = masterFd;
  if (pipe(session->wakePipe) == 0) {
    int rflags = fcntl(session->wakePipe[0], F_GETFL, 0);
    if (rflags >= 0) fcntl(session->wakePipe[0], F_SETFL, rflags | O_NONBLOCK);
    int wflags = fcntl(session->wakePipe[1], F_GETFL, 0);
    if (wflags >= 0) fcntl(session->wakePipe[1], F_SETFL, wflags | O_NONBLOCK);
    fcntl(session->wakePipe[0], F_SETFD, FD_CLOEXEC);
    fcntl(session->wakePipe[1], F_SETFD, FD_CLOEXEC);
  }

  napi_value resourceName;
  napi_create_string_utf8(env, "pong_pty_data", NAPI_AUTO_LENGTH, &resourceName);
  napi_create_threadsafe_function(env, args[1], nullptr, resourceName, TSFN_MAX_QUEUE, 1, nullptr, nullptr, nullptr, CallOnData, &session->onDataTsfn);
  napi_unref_threadsafe_function(env, session->onDataTsfn);

  napi_value exitName;
  napi_create_string_utf8(env, "pong_pty_exit", NAPI_AUTO_LENGTH, &exitName);
  napi_create_threadsafe_function(env, args[2], nullptr, exitName, 4, 1, nullptr, nullptr, nullptr, CallOnExit, &session->onExitTsfn);
  napi_unref_threadsafe_function(env, session->onExitTsfn);

  int sessionId = 0;
  {
    std::lock_guard<std::mutex> lock(g_mutex);
    sessionId = g_nextId++;
    session->id = sessionId;
    g_sessions[sessionId] = session;
  }

  std::thread(ReaderLoop, session).detach();

  napi_value res, idVal, pidVal;
  napi_create_object(env, &res);
  napi_create_int32(env, sessionId, &idVal);
  napi_create_int32(env, static_cast<int32_t>(pid), &pidVal);
  napi_set_named_property(env, res, "id", idVal);
  napi_set_named_property(env, res, "pid", pidVal);
  return res;
}

static std::shared_ptr<PtySession> LookupSession(int32_t id) {
  std::lock_guard<std::mutex> lock(g_mutex);
  auto it = g_sessions.find(id);
  return it != g_sessions.end() ? it->second : nullptr;
}

static napi_value Write(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2];
  if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc < 2) return nullptr;
  int32_t id = 0;
  if (napi_get_value_int32(env, args[0], &id) != napi_ok) return nullptr;
  size_t len = 0;
  if (napi_get_value_string_utf8(env, args[1], nullptr, 0, &len) != napi_ok) return nullptr;
  std::string data(len, '\0');
  if (napi_get_value_string_utf8(env, args[1], data.data(), len + 1, &len) != napi_ok) return nullptr;

  bool wrote = false;
  auto session = LookupSession(id);
  if (session && !session->closed.load()) {
    std::lock_guard<std::mutex> ioLock(session->ioMu);
    if (session->masterFd >= 0 && !session->closed.load()) {
      wrote = true;
      if (!data.empty()) {
        size_t offset = 0;
        if (session->pendingWrite.empty()) {
          while (offset < data.size()) {
            ssize_t w = write(session->masterFd, data.data() + offset, data.size() - offset);
            if (w > 0) {
              offset += static_cast<size_t>(w);
            } else if (w < 0 && errno == EINTR) {
              continue;
            } else if (w < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) {
              break;
            } else {
              wrote = false;
              break;
            }
          }
        }
        if (wrote && offset < data.size()) {
          size_t rem = data.size() - offset;
          if (session->pendingWrite.size() + rem <= MAX_PENDING_WRITE_BYTES) {
            session->pendingWrite.append(data.data() + offset, rem);
            WakeReaderLocked(*session);
          } else {
            wrote = false;
          }
        }
      }
    }
  }

  napi_value ok;
  napi_get_boolean(env, wrote, &ok);
  return ok;
}

static napi_value Resize(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value args[3];
  if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc < 3) return nullptr;
  int32_t id = 0, cols = 100, rows = 28;
  napi_get_value_int32(env, args[0], &id);
  napi_get_value_int32(env, args[1], &cols);
  napi_get_value_int32(env, args[2], &rows);
  if (cols < 10) cols = 10;
  if (rows < 4) rows = 4;

  bool resized = false;
  auto session = LookupSession(id);
  if (session && !session->closed.load()) {
    std::lock_guard<std::mutex> ioLock(session->ioMu);
    if (session->masterFd >= 0 && !session->closed.load()) {
      struct winsize ws;
      memset(&ws, 0, sizeof(ws));
      ws.ws_col = static_cast<unsigned short>(cols);
      ws.ws_row = static_cast<unsigned short>(rows);
      ioctl(session->masterFd, TIOCSWINSZ, &ws);
      resized = true;
    }
  }
  napi_value ok;
  napi_get_boolean(env, resized, &ok);
  return ok;
}

static napi_value Kill(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1];
  if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc < 1) return nullptr;
  int32_t id = 0;
  if (napi_get_value_int32(env, args[0], &id) != napi_ok) return nullptr;

  bool killed = false;
  auto session = LookupSession(id);
  if (session) {
    std::lock_guard<std::mutex> ioLock(session->ioMu);
    session->closed.store(true);
    if (!session->reaped && session->pid > 0) {
      kill(-session->pid, SIGHUP);
      kill(session->pid, SIGHUP);
      kill(session->pid, SIGTERM);
      killed = true;
    }
    WakeReaderLocked(*session);
  }
  napi_value ok;
  napi_get_boolean(env, killed, &ok);
  return ok;
}

static napi_value Init(napi_env env, napi_value exports) {
  napi_value fnSpawn, fnWrite, fnResize, fnKill;
  napi_create_function(env, "spawn", NAPI_AUTO_LENGTH, Spawn, nullptr, &fnSpawn);
  napi_create_function(env, "write", NAPI_AUTO_LENGTH, Write, nullptr, &fnWrite);
  napi_create_function(env, "resize", NAPI_AUTO_LENGTH, Resize, nullptr, &fnResize);
  napi_create_function(env, "kill", NAPI_AUTO_LENGTH, Kill, nullptr, &fnKill);
  napi_set_named_property(env, exports, "spawn", fnSpawn);
  napi_set_named_property(env, exports, "write", fnWrite);
  napi_set_named_property(env, exports, "resize", fnResize);
  napi_set_named_property(env, exports, "kill", fnKill);
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
