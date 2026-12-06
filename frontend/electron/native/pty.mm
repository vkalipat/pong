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
#include <map>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

struct PtySession {
  int id;
  pid_t pid;
  int masterFd;
  int wakePipe[2];
  std::atomic<bool> closed{false};
  napi_threadsafe_function onDataTsfn{nullptr};
  napi_threadsafe_function onExitTsfn{nullptr};
};

struct DataEvent {
  int id;
  std::string data;
};

struct ExitEvent {
  int id;
  int code;
};

static std::mutex g_mutex;
static std::map<int, PtySession*> g_sessions;
static int g_nextId = 1;

static void CallOnData(napi_env env, napi_value js_cb, void* /*ctx*/, void* raw) {
  DataEvent* ev = static_cast<DataEvent*>(raw);
  if (env != nullptr && js_cb != nullptr) {
    napi_value undefined, args[2];
    napi_get_undefined(env, &undefined);
    napi_create_int32(env, ev->id, &args[0]);
    napi_create_string_utf8(env, ev->data.data(), ev->data.size(), &args[1]);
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

static void ReaderLoop(PtySession* s) {
  char buf[8192];
  struct pollfd fds[2];
  fds[0].fd = s->masterFd;
  fds[0].events = POLLIN | POLLHUP;
  fds[1].fd = s->wakePipe[0];
  fds[1].events = POLLIN;

  while (!s->closed.load()) {
    int ready = poll(fds, 2, 250);
    if (ready < 0) {
      if (errno == EINTR) continue;
      break;
    }
    if (ready == 0) continue;
    if (fds[1].revents & POLLIN) break;
    if (fds[0].revents & (POLLIN | POLLHUP | POLLERR)) {
      ssize_t n = read(s->masterFd, buf, sizeof(buf));
      if (n > 0) {
        if (s->onDataTsfn != nullptr) {
          auto* ev = new DataEvent{s->id, std::string(buf, static_cast<size_t>(n))};
          if (napi_call_threadsafe_function(s->onDataTsfn, ev, napi_tsfn_nonblocking) != napi_ok) {
            delete ev;
          }
        }
      } else if (n == 0 || (n < 0 && errno != EAGAIN && errno != EINTR)) {
        break;
      }
    }
  }

  int status = 0;
  int exitCode = 0;
  pid_t waited = 0;
  for (int attempt = 0; attempt < 20; ++attempt) {
    waited = waitpid(s->pid, &status, WNOHANG);
    if (waited != 0) break;
    usleep(20000);
  }
  if (waited == 0) {
    kill(-s->pid, SIGKILL);
    kill(s->pid, SIGKILL);
    waited = waitpid(s->pid, &status, 0);
  }
  if (waited > 0) {
    if (WIFEXITED(status)) exitCode = WEXITSTATUS(status);
    else if (WIFSIGNALED(status)) exitCode = 128 + WTERMSIG(status);
  }

  if (s->onExitTsfn != nullptr) {
    auto* ev = new ExitEvent{s->id, exitCode};
    if (napi_call_threadsafe_function(s->onExitTsfn, ev, napi_tsfn_nonblocking) != napi_ok) {
      delete ev;
    }
  }

  if (s->onDataTsfn != nullptr) napi_release_threadsafe_function(s->onDataTsfn, napi_tsfn_release);
  if (s->onExitTsfn != nullptr) napi_release_threadsafe_function(s->onExitTsfn, napi_tsfn_release);

  {
    std::lock_guard<std::mutex> lock(g_mutex);
    g_sessions.erase(s->id);
  }
  close(s->masterFd);
  if (s->wakePipe[0] >= 0) close(s->wakePipe[0]);
  if (s->wakePipe[1] >= 0) close(s->wakePipe[1]);
  delete s;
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
    if (!cwd.empty()) {
      (void)chdir(cwd.c_str());
    }
    setenv("TERM", "xterm-256color", 1);
    setenv("COLORTERM", "truecolor", 1);
    setenv("TERM_PROGRAM", "Pong", 1);
    if (!pathEnv.empty()) {
      setenv("PATH", pathEnv.c_str(), 1);
    }
    const char* shellName = strrchr(shell.c_str(), '/');
    std::string loginArg0 = std::string("-") + (shellName ? (shellName + 1) : shell.c_str());
    execl(shell.c_str(), loginArg0.c_str(), nullptr);
    _exit(127);
  }

  int flags = fcntl(masterFd, F_GETFL, 0);
  if (flags >= 0) fcntl(masterFd, F_SETFL, flags | O_NONBLOCK);
  fcntl(masterFd, F_SETFD, FD_CLOEXEC);

  auto* session = new PtySession();
  session->pid = pid;
  session->masterFd = masterFd;
  if (pipe(session->wakePipe) != 0) {
    session->wakePipe[0] = -1;
    session->wakePipe[1] = -1;
  } else {
    fcntl(session->wakePipe[0], F_SETFD, FD_CLOEXEC);
    fcntl(session->wakePipe[1], F_SETFD, FD_CLOEXEC);
  }

  napi_value resourceName;
  napi_create_string_utf8(env, "pong_pty_data", NAPI_AUTO_LENGTH, &resourceName);
  napi_create_threadsafe_function(env, args[1], nullptr, resourceName, 0, 1, nullptr, nullptr, nullptr, CallOnData, &session->onDataTsfn);
  napi_unref_threadsafe_function(env, session->onDataTsfn);

  napi_value exitName;
  napi_create_string_utf8(env, "pong_pty_exit", NAPI_AUTO_LENGTH, &exitName);
  napi_create_threadsafe_function(env, args[2], nullptr, exitName, 0, 1, nullptr, nullptr, nullptr, CallOnExit, &session->onExitTsfn);
  napi_unref_threadsafe_function(env, session->onExitTsfn);

  {
    std::lock_guard<std::mutex> lock(g_mutex);
    session->id = g_nextId++;
    g_sessions[session->id] = session;
  }

  std::thread(ReaderLoop, session).detach();

  napi_value res, idVal, pidVal;
  napi_create_object(env, &res);
  napi_create_int32(env, session->id, &idVal);
  napi_create_int32(env, static_cast<int32_t>(pid), &pidVal);
  napi_set_named_property(env, res, "id", idVal);
  napi_set_named_property(env, res, "pid", pidVal);
  return res;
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

  int fd = -1;
  {
    std::lock_guard<std::mutex> lock(g_mutex);
    auto it = g_sessions.find(id);
    if (it != g_sessions.end() && !it->second->closed.load()) fd = it->second->masterFd;
  }
  if (fd >= 0 && !data.empty()) {
    size_t offset = 0;
    while (offset < data.size()) {
      ssize_t w = write(fd, data.data() + offset, data.size() - offset);
      if (w > 0) offset += static_cast<size_t>(w);
      else if (w < 0 && (errno == EINTR || errno == EAGAIN)) { usleep(1000); }
      else break;
    }
  }
  napi_value ok;
  napi_get_boolean(env, fd >= 0, &ok);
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

  int fd = -1;
  {
    std::lock_guard<std::mutex> lock(g_mutex);
    auto it = g_sessions.find(id);
    if (it != g_sessions.end() && !it->second->closed.load()) fd = it->second->masterFd;
  }
  if (fd >= 0) {
    struct winsize ws;
    memset(&ws, 0, sizeof(ws));
    ws.ws_col = static_cast<unsigned short>(cols);
    ws.ws_row = static_cast<unsigned short>(rows);
    ioctl(fd, TIOCSWINSZ, &ws);
  }
  napi_value ok;
  napi_get_boolean(env, fd >= 0, &ok);
  return ok;
}

static napi_value Kill(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1];
  if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc < 1) return nullptr;
  int32_t id = 0;
  if (napi_get_value_int32(env, args[0], &id) != napi_ok) return nullptr;

  pid_t pid = -1;
  int wakeFd = -1;
  {
    std::lock_guard<std::mutex> lock(g_mutex);
    auto it = g_sessions.find(id);
    if (it != g_sessions.end()) {
      it->second->closed.store(true);
      pid = it->second->pid;
      wakeFd = it->second->wakePipe[1];
    }
  }
  if (pid > 0) {
    kill(-pid, SIGHUP);
    kill(pid, SIGHUP);
    kill(pid, SIGTERM);
  }
  if (wakeFd >= 0) {
    const char b = 'x';
    (void)write(wakeFd, &b, 1);
  }
  napi_value ok;
  napi_get_boolean(env, pid > 0, &ok);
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
