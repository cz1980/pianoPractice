#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <mmsystem.h>
#include <objbase.h>
#include <shellapi.h>

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <sstream>
#include <string>
#include <vector>

#include "asio_out.h"
#include "midi_in.h"
#include "protocol.h"
#include "vst_host.h"
#include "wasapi_out.h"

#pragma comment(lib, "winmm.lib")
#pragma comment(lib, "ole32.lib")

namespace {

std::string base64(const std::string& in) {
  static const char* tbl = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string out;
  out.reserve(((in.size() + 2) / 3) * 4);
  size_t i = 0;
  while (i + 2 < in.size()) {
    uint32_t v = ((uint8_t)in[i] << 16) | ((uint8_t)in[i + 1] << 8) | (uint8_t)in[i + 2];
    out.push_back(tbl[(v >> 18) & 63]);
    out.push_back(tbl[(v >> 12) & 63]);
    out.push_back(tbl[(v >> 6) & 63]);
    out.push_back(tbl[v & 63]);
    i += 3;
  }
  if (i + 1 == in.size()) {
    uint32_t v = (uint8_t)in[i] << 16;
    out.push_back(tbl[(v >> 18) & 63]);
    out.push_back(tbl[(v >> 12) & 63]);
    out.push_back('=');
    out.push_back('=');
  } else if (i + 2 == in.size()) {
    uint32_t v = ((uint8_t)in[i] << 16) | ((uint8_t)in[i + 1] << 8);
    out.push_back(tbl[(v >> 18) & 63]);
    out.push_back(tbl[(v >> 12) & 63]);
    out.push_back(tbl[(v >> 6) & 63]);
    out.push_back('=');
  }
  return out;
}

void emit(const std::string& line) {
  std::fwrite(line.data(), 1, line.size(), stdout);
  std::fputc('\n', stdout);
  std::fflush(stdout);
}

void emitError(const std::string& msg) {
  emit("error " + base64(msg));
}

std::string wideToUtf8(const std::wstring& w) {
  if (w.empty()) return {};
  int n = WideCharToMultiByte(CP_UTF8, 0, w.data(), (int)w.size(), nullptr, 0, nullptr, nullptr);
  std::string s(n, '\0');
  WideCharToMultiByte(CP_UTF8, 0, w.data(), (int)w.size(), s.data(), n, nullptr, nullptr);
  return s;
}

std::string fmtMs(double v) {
  char buf[64];
  std::snprintf(buf, sizeof(buf), "%.1f", v);
  return buf;
}

bool fileExists(const std::wstring& p) {
  DWORD a = GetFileAttributesW(p.c_str());
  return a != INVALID_FILE_ATTRIBUTES && !(a & FILE_ATTRIBUTE_DIRECTORY);
}

std::wstring findPianoteqPlugin(const std::wstring& explicitPath) {
  if (!explicitPath.empty()) return explicitPath;
  wchar_t envBuf[1024];
  DWORD n = GetEnvironmentVariableW(L"PIANOTEQ_VST3", envBuf, 1024);
  if (n > 0 && n < 1024 && fileExists(envBuf)) return envBuf;

  const wchar_t* common = L"C:\\Program Files\\Common Files\\VST3";
  const wchar_t* commonX86 = L"C:\\Program Files (x86)\\Common Files\\VST3";

  // Prefer the newest installed version when several Pianoteq folders exist.
  for (const wchar_t* root : {common, commonX86}) {
    std::wstring rootStr(root);
    std::error_code ec;
    if (!std::filesystem::exists(rootStr, ec)) continue;
    std::vector<std::wstring> dirs;
    for (const auto& entry : std::filesystem::directory_iterator(rootStr, ec)) {
      if (!entry.is_directory(ec)) continue;
      std::wstring name = entry.path().filename().wstring();
      if (name.rfind(L"Pianoteq", 0) == 0) dirs.push_back(entry.path().wstring());
      else if (name.rfind(L"Pianoteq", 0) != 0) {
        // also accept a single-file "Pianoteq 9.vst3" later
      }
    }
    std::sort(dirs.begin(), dirs.end(), [](const std::wstring& a, const std::wstring& b) {
      return a > b; // "Pianoteq 9" > "Pianoteq 8"
    });
    for (const auto& d : dirs) {
      std::wstring folder = d.substr(d.find_last_of(L"\\/") + 1);
      std::wstring candidate = d + L"\\" + folder + L".vst3";
      if (fileExists(candidate)) return candidate;
      // fall back to the first *.vst3 inside the folder
      std::error_code ec2;
      for (const auto& e : std::filesystem::directory_iterator(d, ec2)) {
        if (e.is_regular_file(ec2)) {
          auto ext = e.path().extension().wstring();
          std::transform(ext.begin(), ext.end(), ext.begin(), ::towlower);
          if (ext == L".vst3") return e.path().wstring();
        }
      }
    }
    // single-file plugins directly under VST3 root
    std::error_code ec3;
    for (const auto& e : std::filesystem::directory_iterator(rootStr, ec3)) {
      if (e.is_regular_file(ec3)) {
        std::wstring fn = e.path().filename().wstring();
        if (fn.rfind(L"Pianoteq", 0) == 0) return e.path().wstring();
      }
    }
  }
  return {};
}

struct Options {
  std::wstring plugin;
  std::string device;
  bool noAudio = false; // --devtest: load plugin without opening an audio device
  bool verbose = false;
  bool forceWasapi = false;
  int maxBlock = 0;     // override block size in devtest
};

Options parseArgs() {
  Options o;
  int argc = 0;
  LPWSTR* argv = CommandLineToArgvW(GetCommandLineW(), &argc);
  if (!argv) return o;
  for (int i = 1; i < argc; ++i) {
    std::wstring a = argv[i];
    if (a == L"--plugin" && i + 1 < argc) o.plugin = argv[++i];
    else if (a == L"--device" && i + 1 < argc) o.device = wideToUtf8(argv[++i]);
    else if (a == L"--devtest") o.noAudio = true;
    else if (a == L"--verbose") o.verbose = true;
    else if (a == L"--wasapi") o.forceWasapi = true;
    else if (a == L"--block" && i + 1 < argc) o.maxBlock = _wtoi(argv[++i]);
  }
  LocalFree(argv);
  return o;
}

} // namespace

int runEngine() {
  Options opt = parseArgs();
  auto dbg = [&](const std::string& m) {
    if (opt.verbose) {
      std::fprintf(stderr, "[pe] %s\n", m.c_str());
      std::fflush(stderr);
    }
  };
  auto& optRef = opt;
  if (optRef.verbose) _putenv_s("PIANOENGINE_DEBUG", "1");
  dbg("start");
  std::wstring pluginPath = findPianoteqPlugin(optRef.plugin);
  dbg("plugin path: " + wideToUtf8(pluginPath));
  if (pluginPath.empty()) {
    emitError("未找到 Pianoteq VST3 插件（请确认已安装 Pianoteq 9）");
    return 1;
  }
  std::string pluginUtf8 = wideToUtf8(pluginPath);

  AsioOut asio;
  WasapiOut out;
  VstHost vst;
  MidiInput midi(&vst);
  bool audioRunning = false;
  bool usingAsio = false;

  if (opt.noAudio) {
    // Developer diagnostics: render without an audio device and report readiness.
    std::string err;
    int block = opt.maxBlock > 0 ? opt.maxBlock : 256;
    dbg("loading plugin");
    if (!vst.load(pluginUtf8, 48000.0, block, err)) {
      emitError(err);
      return 1;
    }
    dbg("plugin loaded");
    emit("ready 48000 " + std::to_string(block) + " " + std::to_string(block) + " 0.0 devtest " +
         base64(vst.pluginName()) + " " + base64("devtest") + " " + base64(vst.pluginFormat()));
    std::string line;
    while (std::getline(std::cin, line)) {
      std::istringstream ss(line);
      std::string cmd;
      ss >> cmd;
      if (cmd == "quit" || cmd == "exit") break;
      if (cmd == "note") {
        int n = -1, v = -1;
        if (ss >> n >> v && n >= 0 && n <= 127 && v >= 0 && v <= 127) {
          EngineEvent e{};
          e.type = EngineEvent::Note;
          e.a = (uint8_t)n;
          e.c = 0;
          e.value = (uint16_t)v;
          vst.pushEvent(e);
        }
      } else if (cmd == "render") {
        int blocks = 1;
        ss >> blocks;
        std::vector<float> buf((size_t)block * 2);
        double peak = 0.0;
        dbg("render begin");
        for (int i = 0; i < blocks; ++i) {
          vst.render(buf.data(), (uint32_t)block);
          for (float x : buf) peak = std::max(peak, (double)std::fabs(x));
        }
        dbg("render end");
        emit("render " + fmtMs(peak));
      } else if (cmd == "alloff") {
        EngineEvent e{};
        e.type = EngineEvent::AllOff;
        e.c = 255;
        vst.pushEvent(e);
      }
    }
    vst.unload();
    return 0;
  }

  // 1) Open the lowest latency output available: ASIO first, then WASAPI.
  std::string err;
  int sr = 0;
  int period = 0;
  int buffer = 0;
  double deviceLatency = 0;
  std::string modeName, deviceName, formatName;
  auto renderFn = [&vst](float* interleaved, uint32_t frames) { vst.render(interleaved, frames); };

  std::string asioErr;
  std::string audioHint = opt.device.empty() ? defaultAudioDeviceName() : opt.device;
  dbg("audio hint: " + audioHint);
  if (!opt.forceWasapi && asio.prepare(audioHint, asioErr)) {
    usingAsio = true;
    sr = asio.sampleRate();
    period = (int)asio.periodFrames();
    buffer = (int)asio.bufferFrames();
    deviceLatency = asio.latencyMs();
    modeName = asio.mode();
    deviceName = asio.deviceName();
    formatName = asio.formatName();
    dbg("using ASIO: " + deviceName + " " + formatName);
  } else {
    dbg("ASIO unavailable: " + asioErr + "; falling back to WASAPI");
    if (!out.prepare(opt.device, err)) {
      emitError(err);
      return 1;
    }
    sr = out.sampleRate();
    period = (int)out.periodFrames();
    buffer = (int)out.bufferFrames();
    deviceLatency = out.latencyMs();
    modeName = out.mode();
    deviceName = out.deviceName();
    formatName = out.formatName();
  }

  // 2) Load and activate the VST3 plugin at the output device's native rate.
  if (!vst.load(pluginUtf8, (double)sr, buffer, err)) {
    emitError(err);
    if (usingAsio) asio.stop();
    else out.stop();
    return 1;
  }

  // 3) Start rendering: ASIO uses its own driver thread, WASAPI our audio thread.
  bool started = usingAsio ? asio.start(renderFn) : out.start(renderFn);
  if (!started) {
    emitError("无法启动音频输出");
    vst.unload();
    if (usingAsio) asio.stop();
    else out.stop();
    return 1;
  }
  audioRunning = true;

  const double totalLatency = deviceLatency + vst.pluginLatencyMs();
  emit("ready " + std::to_string(sr) + " " + std::to_string(period) + " " +
       std::to_string(buffer) + " " + fmtMs(totalLatency) + " " + modeName + " " +
       base64(vst.pluginName()) + " " + base64(deviceName) + " " + base64(formatName));

  std::string line;
  while (std::getline(std::cin, line)) {
    std::istringstream ss(line);
    std::string cmd;
    ss >> cmd;
    if (cmd == "quit" || cmd == "exit") break;
    if (cmd == "note") {
      int n = -1, v = -1;
      if (ss >> n >> v && n >= 0 && n <= 127 && v >= 0 && v <= 127) {
        EngineEvent e{};
        e.type = EngineEvent::Note;
        e.a = (uint8_t)n;
        e.c = 0;
        e.value = (uint16_t)v;
        vst.pushEvent(e);
      }
    } else if (cmd == "cc") {
      int num = -1, val = -1, ch = 0;
      if (ss >> num >> val && num >= 0 && num <= 129 && val >= 0) {
        ss >> ch;
        if (ch < 0) ch = 0;
        if (ch > 15) ch = 15;
        EngineEvent e{};
        e.type = EngineEvent::CC;
        e.a = (uint8_t)num;
        e.c = (uint8_t)ch;
        e.value = (uint16_t)val;
        vst.pushEvent(e);
      }
    } else if (cmd == "alloff") {
      EngineEvent e{};
      e.type = EngineEvent::AllOff;
      e.c = 255;
      e.value = 0;
      vst.pushEvent(e);
    } else if (cmd == "input") {
      std::string arg;
      ss >> arg;
      if (arg == "off" || arg.empty()) {
        midi.close();
        emit("input off");
      } else {
        uint32_t id = (uint32_t)std::strtoul(arg.c_str(), nullptr, 10);
        midi.close();
        std::string merr;
        if (midi.open(id, merr)) emit("input ok " + std::to_string(id));
        else emit("input fail " + std::to_string(id) + " " + base64(merr));
      }
    }
  }

  midi.close();
  if (audioRunning) {
    if (usingAsio) asio.stop();
    else out.stop();
  }
  vst.unload();
  return 0;
}

int wmain(int, wchar_t**) {
  std::ios::sync_with_stdio(false);
  HRESULT co = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
  timeBeginPeriod(1);
  int rc = runEngine();
  if (SUCCEEDED(co)) CoUninitialize();
  timeEndPeriod(1);
  return rc;
}
