#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <objbase.h>

#ifndef interface
#define interface struct
#endif
#include "iasiodrv.h"

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

#include "asio_out.h"

#pragma comment(lib, "ole32.lib")
#pragma comment(lib, "advapi32.lib")

namespace {

bool adebug() {
  static int v = -1;
  if (v < 0) v = std::getenv("PIANOENGINE_DEBUG") ? 1 : 0;
  return v != 0;
}
void alog(const std::string& m) {
  if (adebug()) {
    std::fprintf(stderr, "[asio] %s\n", m.c_str());
    std::fflush(stderr);
  }
}

std::wstring lowerW(std::wstring s) {
  for (auto& c : s) c = (wchar_t)towlower(c);
  return s;
}

std::wstring fromUtf8(const std::string& s) {
  if (s.empty()) return {};
  int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), nullptr, 0);
  std::wstring w((size_t)n, L'\0');
  MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), w.data(), n);
  return w;
}

std::string toUtf8(const std::wstring& w) {
  if (w.empty()) return {};
  int n = WideCharToMultiByte(CP_UTF8, 0, w.data(), (int)w.size(), nullptr, 0, nullptr, nullptr);
  std::string out((size_t)n, '\0');
  WideCharToMultiByte(CP_UTF8, 0, w.data(), (int)w.size(), out.data(), n, nullptr, nullptr);
  return out;
}

struct AsioDriverEntry {
  std::wstring name;
  CLSID clsid;
  bool valid = false;
};

std::vector<AsioDriverEntry> listAsioDrivers() {
  std::vector<AsioDriverEntry> out;
  HKEY root = nullptr;
  LONG rc = RegOpenKeyExW(HKEY_LOCAL_MACHINE, L"SOFTWARE\\ASIO", 0, KEY_READ | KEY_WOW64_64KEY, &root);
  if (rc != ERROR_SUCCESS)
    rc = RegOpenKeyExW(HKEY_LOCAL_MACHINE, L"SOFTWARE\\ASIO", 0, KEY_READ, &root);
  if (rc != ERROR_SUCCESS) return out;

  for (DWORD i = 0;; ++i) {
    wchar_t subName[256];
    DWORD len = 256;
    rc = RegEnumKeyExW(root, i, subName, &len, nullptr, nullptr, nullptr, nullptr);
    if (rc != ERROR_SUCCESS) break;
    HKEY sub = nullptr;
    if (RegOpenKeyExW(root, subName, 0, KEY_READ, &sub) != ERROR_SUCCESS) continue;
    wchar_t clsidStr[128];
    DWORD cb = sizeof(clsidStr);
    DWORD type = 0;
    AsioDriverEntry e;
    e.name = subName;
    if (RegQueryValueExW(sub, L"CLSID", nullptr, &type, (LPBYTE)clsidStr, &cb) == ERROR_SUCCESS &&
        type == REG_SZ) {
      CLSID clsid;
      if (SUCCEEDED(CLSIDFromString(clsidStr, &clsid))) {
        e.clsid = clsid;
        e.valid = true;
        out.push_back(e);
        alog("found ASIO driver: " + toUtf8(subName));
      }
    }
    RegCloseKey(sub);
  }
  RegCloseKey(root);
  return out;
}

const char* sampleTypeName(ASIOSampleType t) {
  switch (t) {
    case ASIOSTFloat32LSB: return "32-bit float";
    case ASIOSTFloat64LSB: return "64-bit float";
    case ASIOSTInt32LSB: return "32-bit";
    case ASIOSTInt32LSB24: return "24-bit";
    case ASIOSTInt16LSB: return "16-bit";
    case ASIOSTInt24LSB: return "24-bit packed";
    default: return "unsupported";
  }
}

bool supportedType(ASIOSampleType t) {
  return t == ASIOSTFloat32LSB || t == ASIOSTFloat64LSB || t == ASIOSTInt32LSB ||
         t == ASIOSTInt32LSB24 || t == ASIOSTInt16LSB || t == ASIOSTInt24LSB;
}

} // namespace

struct AsioOut::Impl {
  IASIO* asio = nullptr;
  CLSID clsid{};
  bool comInited = false;
  bool buffersCreated = false;
  bool started = false;

  std::string driverName;
  std::string mode;
  std::string formatName;
  int sampleRate = 0;
  long bufferSize = 0;
  long outLatencySamples = 0;
  double latencyMs = 0;
  ASIOSampleType outType[2] = {ASIOSTFloat32LSB, ASIOSTFloat32LSB};
  ASIOBufferInfo infos[2]{};
  ASIOCallbacks callbacks{};
  RenderFn fn;
  std::vector<float> mix;

  static Impl* active;

  ~Impl() { cleanup(); }

  void cleanup() {
    if (asio) {
      if (started) {
        asio->stop();
        started = false;
      }
      if (buffersCreated) {
        asio->disposeBuffers();
        buffersCreated = false;
      }
      asio->Release();
      asio = nullptr;
    }
    if (active == this) active = nullptr;
  }

  static void __cdecl cbBufferSwitch(long index, ASIOBool) {
    if (active) active->onBuffer(index);
  }
  static void __cdecl cbSampleRateDidChange(ASIOSampleRate) {}
  static long __cdecl cbAsioMessage(long selector, long value, void*, double*) {
    switch (selector) {
      case kAsioSelectorSupported:
        switch (value) {
          case kAsioEngineVersion:
          case kAsioResetRequest:
          case kAsioResyncRequest:
          case kAsioLatenciesChanged:
          case kAsioSupportsTimeInfo:
          case kAsioSupportsTimeCode:
            return 1;
          default:
            return 0;
        }
      case kAsioEngineVersion:
        return 2;
      case kAsioSupportsTimeInfo:
        return 1;
      case kAsioSupportsTimeCode:
        return 0;
      case kAsioResetRequest:
        return 0;
      case kAsioLatenciesChanged:
        return 1;
      default:
        return 0;
    }
  }
  static ASIOTime* __cdecl cbBufferSwitchTimeInfo(ASIOTime* params, long index, ASIOBool) {
    if (active) active->onBuffer(index);
    return params;
  }

  void onBuffer(long index) {
    if (!fn || !buffersCreated || index < 0 || index > 1) return;
    const uint32_t frames = (uint32_t)bufferSize;
    fn(mix.data(), frames);
    const float* src = mix.data();

    for (int ch = 0; ch < 2; ++ch) {
      void* ptr = infos[ch].buffers[index];
      if (!ptr) continue;
      const ASIOSampleType t = outType[ch];
      const bool left = ch == 0;
      switch (t) {
        case ASIOSTFloat32LSB: {
          float* dst = reinterpret_cast<float*>(ptr);
          for (uint32_t i = 0; i < frames; ++i) dst[i] = src[i * 2 + (left ? 0 : 1)];
          break;
        }
        case ASIOSTFloat64LSB: {
          double* dst = reinterpret_cast<double*>(ptr);
          for (uint32_t i = 0; i < frames; ++i) dst[i] = (double)src[i * 2 + (left ? 0 : 1)];
          break;
        }
        case ASIOSTInt32LSB: {
          int32_t* dst = reinterpret_cast<int32_t*>(ptr);
          for (uint32_t i = 0; i < frames; ++i) {
            float x = src[i * 2 + (left ? 0 : 1)];
            if (!(x == x)) x = 0.f;
            x = x > 1.f ? 1.f : (x < -1.f ? -1.f : x);
            dst[i] = (int32_t)lrintf(x * 2147483647.f);
          }
          break;
        }
        case ASIOSTInt32LSB24: {
          int32_t* dst = reinterpret_cast<int32_t*>(ptr);
          for (uint32_t i = 0; i < frames; ++i) {
            float x = src[i * 2 + (left ? 0 : 1)];
            if (!(x == x)) x = 0.f;
            x = x > 1.f ? 1.f : (x < -1.f ? -1.f : x);
            int32_t v = (int32_t)lrintf(x * 8388607.f);
            dst[i] = (int32_t)((uint32_t)v << 8);
          }
          break;
        }
        case ASIOSTInt16LSB: {
          int16_t* dst = reinterpret_cast<int16_t*>(ptr);
          for (uint32_t i = 0; i < frames; ++i) {
            float x = src[i * 2 + (left ? 0 : 1)];
            if (!(x == x)) x = 0.f;
            x = x > 1.f ? 1.f : (x < -1.f ? -1.f : x);
            dst[i] = (int16_t)lrintf(x * 32767.f);
          }
          break;
        }
        case ASIOSTInt24LSB: {
          uint8_t* dst = reinterpret_cast<uint8_t*>(ptr);
          for (uint32_t i = 0; i < frames; ++i) {
            float x = src[i * 2 + (left ? 0 : 1)];
            if (!(x == x)) x = 0.f;
            x = x > 1.f ? 1.f : (x < -1.f ? -1.f : x);
            int32_t v = (int32_t)lrintf(x * 8388607.f);
            dst[i * 3] = (uint8_t)(v & 0xFF);
            dst[i * 3 + 1] = (uint8_t)((v >> 8) & 0xFF);
            dst[i * 3 + 2] = (uint8_t)((v >> 16) & 0xFF);
          }
          break;
        }
        default:
          break;
      }
    }
  }
};

AsioOut::Impl* AsioOut::Impl::active = nullptr;

AsioOut::AsioOut() : impl_(new Impl()) {}
AsioOut::~AsioOut() {
  stop();
  delete impl_;
}

int AsioOut::sampleRate() const { return impl_->sampleRate; }
uint32_t AsioOut::periodFrames() const { return (uint32_t)impl_->bufferSize; }
uint32_t AsioOut::bufferFrames() const { return (uint32_t)impl_->bufferSize; }
double AsioOut::latencyMs() const { return impl_->latencyMs; }
const std::string& AsioOut::mode() const { return impl_->mode; }
const std::string& AsioOut::deviceName() const { return impl_->driverName; }
const std::string& AsioOut::formatName() const { return impl_->formatName; }

bool AsioOut::prepare(const std::string& deviceMatch, std::string& err) {
  auto* s = impl_;
  s->cleanup();

  auto drivers = listAsioDrivers();
  if (drivers.empty()) {
    err = "未安装 ASIO 驱动";
    return false;
  }

  // Prefer a driver whose name tokens overlap the requested device name.
  // Generic ASIO bridges (ASIO4ALL / FlexASIO) are always eligible.
  int pick = -1;
  if (!deviceMatch.empty()) {
    std::wstring want = lowerW(fromUtf8(deviceMatch));
    for (size_t i = 0; i < drivers.size(); ++i) {
      std::wstring dn = lowerW(drivers[i].name);
      if (dn.find(L"asio4all") != std::wstring::npos || dn.find(L"flexasio") != std::wstring::npos ||
          dn.find(L"fl asio") != std::wstring::npos) {
        pick = (int)i;
        break;
      }
      if (!want.empty() && (dn.find(want) != std::wstring::npos || want.find(dn) != std::wstring::npos)) {
        pick = (int)i;
        break;
      }
      // token overlap ("Yamaha Steinberg USB ASIO" vs "Line (3- Steinberg UR22C)")
      std::wstring tok;
      for (size_t k = 0; k <= dn.size(); ++k) {
        if (k == dn.size() || dn[k] == L' ') {
          if (tok.size() >= 4 && want.find(tok) != std::wstring::npos) {
            pick = (int)i;
            break;
          }
          tok.clear();
        } else {
          tok.push_back(dn[k]);
        }
      }
      if (pick >= 0) break;
    }
  }
  if (pick < 0) {
    if (!deviceMatch.empty()) {
      err = "ASIO 驱动与当前播放设备不匹配";
      return false;
    }
    pick = 0;
  }

  for (size_t attempt = 0; attempt < drivers.size() && !s->asio; ++attempt) {
    const auto& d = drivers[(pick + attempt) % drivers.size()];
    // ASIO drivers are COM in-proc servers. Some register their custom
    // interface IID as the CLSID (like the SDK sample host assumes), others
    // (e.g. Yamaha Steinberg USB ASIO) only accept IID_IUnknown here.
    IASIO* asio = nullptr;
    HRESULT hr = CoCreateInstance(d.clsid, nullptr, CLSCTX_INPROC_SERVER, d.clsid, (void**)&asio);
    if (FAILED(hr) || !asio) {
      IUnknown* unk = nullptr;
      hr = CoCreateInstance(d.clsid, nullptr, CLSCTX_INPROC_SERVER, IID_IUnknown, (void**)&unk);
      if (SUCCEEDED(hr) && unk) {
        IASIO* viaQi = nullptr;
        if (SUCCEEDED(unk->QueryInterface(d.clsid, (void**)&viaQi)) && viaQi) {
          unk->Release();
          asio = viaQi;
        } else {
          // The object's primary vtable begins with IUnknown followed by IASIO.
          asio = reinterpret_cast<IASIO*>(unk);
        }
      }
    }
    if (!asio) {
      char hrStr[32];
      std::snprintf(hrStr, sizeof(hrStr), "0x%08lX", (unsigned long)hr);
      alog("CoCreateInstance failed for " + toUtf8(d.name) + " hr=" + hrStr);
      continue;
    }
    if (!asio->init(nullptr)) {
      char msg[256] = {0};
      asio->getErrorMessage(msg);
      alog("init failed: " + std::string(msg) + " (msg bytes=" + std::to_string(strlen(msg)) +
           ", dir=" + std::to_string((int)msg[0]) + ")");
      asio->Release();
      continue;
    }
    s->asio = asio;
    s->clsid = d.clsid;
    char nameBuf[64] = {0};
    asio->getDriverName(nameBuf);
    s->driverName = nameBuf;
    s->mode = "asio";
  }
  if (!s->asio) {
    err = "ASIO 驱动初始化失败";
    return false;
  }
  alog("driver=" + s->driverName);

  long nin = 0, nout = 0;
  if (s->asio->getChannels(&nin, &nout) != ASE_OK || nout < 2) {
    err = "ASIO 驱动没有可用的立体声输出";
    s->cleanup();
    return false;
  }

  // Sample rate: keep the driver's current rate when possible.
  ASIOSampleRate cur = 0;
  s->asio->getSampleRate(&cur);
  std::vector<int> rateCandidates;
  if (cur > 0) rateCandidates.push_back((int)cur);
  for (int r : {48000, 44100})
    if (std::find(rateCandidates.begin(), rateCandidates.end(), r) == rateCandidates.end())
      rateCandidates.push_back(r);
  bool rateOk = false;
  for (int r : rateCandidates) {
    if (s->asio->canSampleRate((ASIOSampleRate)r) == ASE_OK) {
      if (s->asio->setSampleRate((ASIOSampleRate)r) == ASE_OK) {
        ASIOSampleRate got = 0;
        s->asio->getSampleRate(&got);
        s->sampleRate = got > 0 ? (int)got : r;
        rateOk = true;
        break;
      }
    }
  }
  if (!rateOk) {
    err = "ASIO 驱动不支持 48000/44100 Hz";
    s->cleanup();
    return false;
  }
  alog("sampleRate=" + std::to_string(s->sampleRate));

  long minS = 0, maxS = 0, prefS = 0, gran = 0;
  if (s->asio->getBufferSize(&minS, &maxS, &prefS, &gran) != ASE_OK) {
    err = "无法获取 ASIO 缓冲区大小";
    s->cleanup();
    return false;
  }
  alog("buffer size range min=" + std::to_string(minS) + " max=" + std::to_string(maxS) +
       " pref=" + std::to_string(prefS) + " gran=" + std::to_string(gran));

  auto isValidSize = [&](long v) {
    if (v < minS || v > maxS) return false;
    if (gran == -1) return (v & (v - 1)) == 0;
    if (gran <= 0) return true;
    return ((v - minS) % gran) == 0;
  };
  long chosen = 0;
  const long preferredList[] = {128, 192, 96, 160, 256, 64, 320, 384, 512, 768, 1024};
  for (long c : preferredList) {
    if (isValidSize(c)) {
      chosen = c;
      break;
    }
  }
  if (!chosen) {
    const long fallbackList[] = {1024, 960, 768, 512, 480, 384, 320, 256, 192, 160, 128, 96, 64, 32};
    for (long c : fallbackList) {
      if (isValidSize(c)) {
        chosen = c;
        break;
      }
    }
  }
  if (!chosen) chosen = prefS > 0 ? prefS : (minS > 0 ? minS : 256);
  s->bufferSize = chosen;
  alog("bufferSize=" + std::to_string(chosen));

  for (int ch = 0; ch < 2; ++ch) {
    s->infos[ch].isInput = ASIOFalse;
    s->infos[ch].channelNum = ch;
    s->infos[ch].buffers[0] = nullptr;
    s->infos[ch].buffers[1] = nullptr;
  }
  s->callbacks.bufferSwitch = &Impl::cbBufferSwitch;
  s->callbacks.sampleRateDidChange = &Impl::cbSampleRateDidChange;
  s->callbacks.asioMessage = &Impl::cbAsioMessage;
  s->callbacks.bufferSwitchTimeInfo = &Impl::cbBufferSwitchTimeInfo;

  ASIOError ce = s->asio->createBuffers(s->infos, 2, s->bufferSize, &s->callbacks);
  if (ce != ASE_OK) {
    err = "ASIO createBuffers 失败，错误码 " + std::to_string((int)ce);
    s->cleanup();
    return false;
  }
  s->buffersCreated = true;

  for (int ch = 0; ch < 2; ++ch) {
    ASIOChannelInfo ci{};
    ci.channel = ch;
    ci.isInput = ASIOFalse;
    if (s->asio->getChannelInfo(&ci) != ASE_OK || !ci.isActive || !supportedType(ci.type)) {
      err = std::string("ASIO 输出通道格式不受支持: ") + sampleTypeName(ci.type);
      s->cleanup();
      return false;
    }
    s->outType[ch] = ci.type;
  }
  alog(std::string("channel type=") + sampleTypeName(s->outType[0]));

  long inLat = 0, outLat = 0;
  if (s->asio->getLatencies(&inLat, &outLat) == ASE_OK) s->outLatencySamples = outLat;
  const long total = std::max(s->bufferSize, s->outLatencySamples);
  s->latencyMs = (double)(total + 1) * 1000.0 / s->sampleRate;
  s->formatName = std::to_string(s->sampleRate) + " Hz / " + sampleTypeName(s->outType[0]) + " / " +
                  std::to_string(s->bufferSize) + " samples";
  s->mix.assign((size_t)s->bufferSize * 2, 0.f);
  alog("latencySamples out=" + std::to_string(outLat) + " estMs=" + std::to_string(s->latencyMs));
  Impl::active = s;
  return true;
}

bool AsioOut::start(RenderFn fn) {
  auto* s = impl_;
  if (!s->asio || !s->buffersCreated) return false;
  s->fn = std::move(fn);
  Impl::active = s;
  ASIOError e = s->asio->start();
  if (e != ASE_OK) {
    alog("ASIO start failed " + std::to_string((int)e));
    return false;
  }
  s->started = true;
  return true;
}

void AsioOut::stop() {
  auto* s = impl_;
  if (!s->asio) return;
  if (s->started) {
    s->asio->stop();
    s->started = false;
  }
}
