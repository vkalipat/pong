// Native macOS Force Touch trackpad haptics (NSHapticFeedbackManager) via ABI-stable Node-API.
#define NAPI_VERSION 8
#include <node_api.h>
#import <AppKit/AppKit.h>
#import <dispatch/dispatch.h>
#include <string.h>

static napi_value Perform(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1];
  if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok || argc < 1) {
    return NULL;
  }

  char buf[32];
  size_t len = 0;
  if (napi_get_value_string_utf8(env, args[0], buf, sizeof(buf), &len) != napi_ok) {
    return NULL;
  }

  NSHapticFeedbackPattern pattern;
  if (strcmp(buf, "generic") == 0) {
    pattern = NSHapticFeedbackPatternGeneric;
  } else if (strcmp(buf, "alignment") == 0) {
    pattern = NSHapticFeedbackPatternAlignment;
  } else if (strcmp(buf, "levelChange") == 0) {
    pattern = NSHapticFeedbackPatternLevelChange;
  } else {
    return NULL;
  }

  void (^fire)(void) = ^{
    [[NSHapticFeedbackManager defaultPerformer]
        performFeedbackPattern:pattern
               performanceTime:NSHapticFeedbackPerformanceTimeNow];
  };

  if ([NSThread isMainThread]) {
    fire();
  } else {
    dispatch_async(dispatch_get_main_queue(), fire);
  }

  napi_value ok;
  napi_get_boolean(env, true, &ok);
  return ok;
}

static napi_value Init(napi_env env, napi_value exports) {
  napi_value fn;
  napi_create_function(env, "perform", NAPI_AUTO_LENGTH, Perform, NULL, &fn);
  napi_set_named_property(env, exports, "perform", fn);
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
