#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <objbase.h>
#include <mmdeviceapi.h>
#include <audioclient.h>
#include <functiondiscoverykeys_devpkey.h>
#include <ksmedia.h>
#include <avrt.h>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

#include "wasapi_out.h"

#pragma comment(lib, "ole32.lib")
#pragma comment(lib, "avrt.lib")

namespace {

std::wstring fromUtf8(const std::string& s) {
  if (s.empty()) return {};
  int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), nullptr, 0);
  std::wstring w(n, L'\0');
  MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), w.data(), n);
  return w;
}

std::wstring lower(std::wstring s) {
  for (auto& c : s) c = (wchar_t)towlower(c);
  return s;
}

std::string toUtf8(const std::wstring& w) {
  if (w.empty()) return {};
  int n = WideCharToMultiByte(CP_UTF8, 0, w.data(), (int)w.size(), nullptr, 0, nullptr, nullptr);
  std::string out((size_t)n, '\0');
  WideCharToMultiByte(CP_UTF8, 0, w.data(), (int)w.size(), out.data(), n, nullptr, nullptr);
  return out;
}

std::wstring deviceFriendlyName(IMMDevice* dev) {
  std::wstring name;
  IPropertyStore* store = nullptr;
  if (dev && SUCCEEDED(dev->OpenPropertyStore(STGM_READ, &store)) && store) {
    PROPVARIANT pv;
    PropVariantInit(&pv);
    if (SUCCEEDED(store->GetValue(PKEY_Device_FriendlyName, &pv)) && pv.vt == VT_LPWSTR && pv.pwszVal)
      name = pv.pwszVal;
    PropVariantClear(&pv);
    store->Release();
  }
  return name;
}

IMMDevice* pickDevice(IMMDeviceEnumerator* en, const std::string& match) {
  IMMDevice* chosen = nullptr;
  if (!match.empty()) {
    const std::wstring want = lower(fromUtf8(match));
    IMMDeviceCollection* coll = nullptr;
    if (SUCCEEDED(en->EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE, &coll)) && coll) {
      UINT count = 0;
      coll->GetCount(&count);
      for (UINT i = 0; i < count; ++i) {
        IMMDevice* d = nullptr;
        if (FAILED(coll->Item(i, &d)) || !d) continue;
        std::wstring nm = lower(deviceFriendlyName(d));
        if (nm.find(want) != std::wstring::npos) {
          chosen = d;
          break;
        }
        d->Release();
      }
      coll->Release();
    }
  }
  if (!chosen) {
    if (FAILED(en->GetDefaultAudioEndpoint(eRender, eConsole, &chosen)) || !chosen)
      en->GetDefaultAudioEndpoint(eRender, eMultimedia, &chosen);
  }
  return chosen;
}

bool wdebug() {
  static int v = -1;
  if (v < 0) v = std::getenv("PIANOENGINE_DEBUG") ? 1 : 0;
  return v != 0;
}
void wlog(const std::string& m) {
  if (wdebug()) {
    std::fprintf(stderr, "[wasapi] %s\n", m.c_str());
    std::fflush(stderr);
  }
}

bool isFloatMix(const WAVEFORMATEX* mf) {
  if (mf->wFormatTag == WAVE_FORMAT_IEEE_FLOAT) return true;
  if (mf->wFormatTag == WAVE_FORMAT_EXTENSIBLE && mf->cbSize >= 22) {
    const auto* ext = reinterpret_cast<const WAVEFORMATEXTENSIBLE*>(mf);
    return IsEqualGUID(ext->SubFormat, KSDATAFORMAT_SUBTYPE_IEEE_FLOAT) != 0;
  }
  return false;
}

} // namespace

struct WasapiOut::Impl {
  enum class SampleFmt { F32, PCM16, PCM24 };

  IMMDeviceEnumerator* enumerator = nullptr;
  IMMDevice* device = nullptr;
  IAudioClient* client = nullptr;
  IAudioRenderClient* render = nullptr;
  HANDLE event = nullptr;
  HANDLE thread = nullptr;
  std::atomic<bool> stopReq{false};
  std::atomic<bool> failed{false};
  RenderFn fn;
  UINT32 bufferFrames = 0;
  UINT32 periodFrames = 0;
  int sampleRate = 0;
  int channels = 2;
  SampleFmt fmt = SampleFmt::F32;
  std::string mode;
  std::string deviceName;
  std::string formatName;
  double latencyMs = 0;
  std::vector<float> mix;

  ~Impl() { cleanup(); }

  void cleanup() {
    if (thread) {
      stopReq.store(true);
      if (event) SetEvent(event);
      WaitForSingleObject(thread, 2000);
      CloseHandle(thread);
      thread = nullptr;
    }
    if (client) {
      client->Stop();
    }
    if (render) {
      render->Release();
      render = nullptr;
    }
    if (event) {
      CloseHandle(event);
      event = nullptr;
    }
    if (client) {
      client->Release();
      client = nullptr;
    }
    if (device) {
      device->Release();
      device = nullptr;
    }
    if (enumerator) {
      enumerator->Release();
      enumerator = nullptr;
    }
  }
};

namespace {
DWORD WINAPI audioThread(LPVOID param) {
  auto* s = reinterpret_cast<WasapiOut::Impl*>(param);
  CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  DWORD taskIndex = 0;
  HANDLE avrt = AvSetMmThreadCharacteristicsW(L"Pro Audio", &taskIndex);
  SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_TIME_CRITICAL);

  const UINT32 bufferFrames = s->bufferFrames;
  const int ch = s->channels;
  while (!s->stopReq.load(std::memory_order_acquire)) {
    DWORD w = WaitForSingleObject(s->event, 500);
    if (s->stopReq.load(std::memory_order_acquire)) break;
    if (w != WAIT_OBJECT_0) continue;
    UINT32 padding = 0;
    if (FAILED(s->client->GetCurrentPadding(&padding))) { s->failed.store(true); break; }
    UINT32 avail = bufferFrames > padding ? bufferFrames - padding : 0;
    if (!avail) continue;
    BYTE* data = nullptr;
    if (FAILED(s->render->GetBuffer(avail, &data)) || !data) { s->failed.store(true); break; }

    s->fn(s->mix.data(), avail);

    const float* src = s->mix.data();
    if (ch == 2 && s->fmt == WasapiOut::Impl::SampleFmt::F32) {
      std::memcpy(data, src, sizeof(float) * 2 * avail);
    } else if (s->fmt == WasapiOut::Impl::SampleFmt::F32) {
      float* dst = reinterpret_cast<float*>(data);
      for (UINT32 i = 0; i < avail; ++i) {
        float* frame = dst + (size_t)i * ch;
        frame[0] = src[i * 2];
        frame[1] = ch > 1 ? src[i * 2 + 1] : src[i * 2];
        for (int c = 2; c < ch; ++c) frame[c] = 0.f;
      }
    } else if (s->fmt == WasapiOut::Impl::SampleFmt::PCM16) {
      int16_t* dst = reinterpret_cast<int16_t*>(data);
      for (UINT32 i = 0; i < avail; ++i) {
        int16_t* frame = dst + (size_t)i * ch;
        for (int j = 0; j < 2; ++j) {
          float x = src[i * 2 + j];
          if (!(x == x)) x = 0.f;
          x = x > 1.f ? 1.f : (x < -1.f ? -1.f : x);
          frame[j] = (int16_t)lrintf(x * 32767.f);
        }
        for (int c = 2; c < ch; ++c) frame[c] = 0;
      }
    } else { // PCM24 stored left aligned in a 32-bit container
      int32_t* dst = reinterpret_cast<int32_t*>(data);
      for (UINT32 i = 0; i < avail; ++i) {
        int32_t* frame = dst + (size_t)i * ch;
        for (int j = 0; j < 2; ++j) {
          float x = src[i * 2 + j];
          if (!(x == x)) x = 0.f;
          x = x > 1.f ? 1.f : (x < -1.f ? -1.f : x);
          int32_t v = (int32_t)lrintf(x * 8388607.f);
          frame[j] = (int32_t)((uint32_t)v << 8);
        }
        for (int c = 2; c < ch; ++c) frame[c] = 0;
      }
    }
    s->render->ReleaseBuffer(avail, 0);
  }

  if (avrt) AvRevertMmThreadCharacteristics(avrt);
  CoUninitialize();
  return 0;
}
} // namespace

std::string defaultAudioDeviceName() {
  std::string result;
  IMMDeviceEnumerator* en = nullptr;
  if (FAILED(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL,
                              __uuidof(IMMDeviceEnumerator), (void**)&en)) ||
      !en)
    return result;
  IMMDevice* dev = pickDevice(en, "");
  if (dev) {
    result = toUtf8(deviceFriendlyName(dev));
    dev->Release();
  }
  en->Release();
  return result;
}

WasapiOut::WasapiOut() : impl_(new Impl()) {}
WasapiOut::~WasapiOut() {
  stop();
  delete impl_;
}

int WasapiOut::sampleRate() const { return impl_->sampleRate; }
uint32_t WasapiOut::periodFrames() const { return impl_->periodFrames; }
uint32_t WasapiOut::bufferFrames() const { return impl_->bufferFrames; }
double WasapiOut::latencyMs() const { return impl_->latencyMs; }
const std::string& WasapiOut::mode() const { return impl_->mode; }
const std::string& WasapiOut::deviceName() const { return impl_->deviceName; }
const std::string& WasapiOut::formatName() const { return impl_->formatName; }

bool WasapiOut::prepare(const std::string& deviceMatch, std::string& err) {
  auto* s = impl_;
  s->cleanup();

  HRESULT hr = CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL,
                                __uuidof(IMMDeviceEnumerator), (void**)&s->enumerator);
  if (FAILED(hr) || !s->enumerator) {
    err = "无法创建 WASAPI 设备枚举器";
    return false;
  }
  s->device = pickDevice(s->enumerator, deviceMatch);
  if (!s->device) {
    err = "未找到可用的音频输出设备";
    return false;
  }
  s->deviceName = toUtf8(deviceFriendlyName(s->device));

  // --- query device mix format once to know the preferred sample rate ---
  int mixRate = 48000;
  {
    IAudioClient* probe = nullptr;
    if (SUCCEEDED(s->device->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr, (void**)&probe)) && probe) {
      WAVEFORMATEX* mix = nullptr;
      if (SUCCEEDED(probe->GetMixFormat(&mix)) && mix) {
        mixRate = (int)mix->nSamplesPerSec;
        CoTaskMemFree(mix);
      }
      probe->Release();
    }
  }

  // =========================================================================
  // 1) Exclusive mode attempt: low latency PCM straight from the plugin.
  // =========================================================================
  const int rates[] = {48000, 44100, mixRate};
  for (int ri = 0; ri < 3; ++ri) {
    const int rate = rates[ri];
    if (rate <= 0) continue;
    bool dup = false;
    for (int k = 0; k < ri; ++k) if (rates[k] == rate) dup = true;
    if (dup) continue;

    struct FmtCand { Impl::SampleFmt fmt; int bits; int validBits; bool flt; const char* label; };
    const FmtCand cands[] = {
        {Impl::SampleFmt::F32, 32, 32, true, "32-bit float"},
        {Impl::SampleFmt::PCM24, 32, 24, false, "24-bit"},
        {Impl::SampleFmt::PCM16, 16, 16, false, "16-bit"},
    };

    for (const auto& cand : cands) {
      WAVEFORMATEXTENSIBLE wf;
      std::memset(&wf, 0, sizeof(wf));
      wf.Format.wFormatTag = WAVE_FORMAT_EXTENSIBLE;
      wf.Format.nChannels = 2;
      wf.Format.nSamplesPerSec = (DWORD)rate;
      wf.Format.wBitsPerSample = (WORD)cand.bits;
      wf.Format.nBlockAlign = (WORD)(2 * cand.bits / 8);
      wf.Format.nAvgBytesPerSec = wf.Format.nBlockAlign * (DWORD)rate;
      wf.Format.cbSize = sizeof(WAVEFORMATEXTENSIBLE) - sizeof(WAVEFORMATEX);
      wf.Samples.wValidBitsPerSample = (WORD)cand.validBits;
      wf.dwChannelMask = SPEAKER_FRONT_LEFT | SPEAKER_FRONT_RIGHT;
      wf.SubFormat = cand.flt ? KSDATAFORMAT_SUBTYPE_IEEE_FLOAT : KSDATAFORMAT_SUBTYPE_PCM;

      IAudioClient* cl = nullptr;
      if (FAILED(s->device->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr, (void**)&cl)) || !cl) continue;

      WAVEFORMATEX* closest = nullptr;
      HRESULT sup = cl->IsFormatSupported(AUDCLNT_SHAREMODE_EXCLUSIVE, &wf.Format, &closest);
      if (closest) CoTaskMemFree(closest);
      if (sup != S_OK) {
        wlog("exclusive " + std::to_string(rate) + "/" + cand.label + " unsupported hr=0x" + std::to_string((unsigned long)sup));
        cl->Release();
        continue;
      }

      REFERENCE_TIME defRaw = 0, minRaw = 0;
      cl->GetDevicePeriod(&defRaw, &minRaw);
      const UINT32 defPeriod = defRaw > 0 ? (UINT32)defRaw : 100000;

      const UINT32 blockCandidates[] = {64, 128, 192, 256, 480, 512};
      bool ok = false;
      for (UINT32 block : blockCandidates) {
        UINT32 usedBlock = block;
        const REFERENCE_TIME hnsBlock = (REFERENCE_TIME)block * 10000000LL / rate;
        // Event driven exclusive streams use the buffer duration as periodicity.
        hr = cl->Initialize(AUDCLNT_SHAREMODE_EXCLUSIVE, AUDCLNT_STREAMFLAGS_EVENTCALLBACK, hnsBlock,
                            hnsBlock, &wf.Format, nullptr);
        if (FAILED(hr)) {
          wlog("exclusive init " + std::to_string(rate) + "/" + cand.label + " block=" + std::to_string(block) +
               " hr=0x" + std::to_string((unsigned long)hr));
        }
        if (SUCCEEDED(hr)) {
          UINT32 buf = 0;
          cl->GetBufferSize(&buf);
          if (buf == 0) { hr = E_FAIL; continue; }
          s->client = cl;
          s->bufferFrames = buf;
          s->periodFrames = usedBlock ? usedBlock : (buf > 1 ? buf / 2 : buf);
          s->sampleRate = rate;
          s->channels = 2;
          s->fmt = cand.fmt;
          s->mode = "exclusive";
          s->formatName = std::to_string(rate) + " Hz / " + cand.label;
          s->latencyMs = s->bufferFrames * 1000.0 / s->sampleRate + 1.0;
          ok = true;
          break;
        }
      }
      if (ok) break;
      cl->Release();
    }
    if (s->client) break;
  }

  // =========================================================================
  // 2) Shared mode fallback, preferring IAudioClient3's smallest period.
  // =========================================================================
  if (!s->client) {
    IAudioClient* cl = nullptr;
    if (FAILED(s->device->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr, (void**)&cl)) || !cl) {
      err = "无法激活音频客户端";
      return false;
    }
    WAVEFORMATEX* mix = nullptr;
    if (FAILED(cl->GetMixFormat(&mix)) || !mix) {
      cl->Release();
      err = "无法获取音频设备格式";
      return false;
    }
    const bool flt = isFloatMix(mix);
    const int bits = mix->wBitsPerSample;
    if (!flt && bits != 16 && bits != 24 && bits != 32) {
      CoTaskMemFree(mix);
      cl->Release();
      err = "不支持的音频设备格式";
      return false;
    }
    s->sampleRate = (int)mix->nSamplesPerSec;
    s->channels = (int)mix->nChannels;
    s->fmt = flt ? Impl::SampleFmt::F32 : (bits == 16 ? Impl::SampleFmt::PCM16 : Impl::SampleFmt::PCM24);

    bool ok = false;
    // --- IAudioClient3 low latency shared stream ---
    IAudioClient3* c3 = nullptr;
    if (SUCCEEDED(cl->QueryInterface(__uuidof(IAudioClient3), (void**)&c3)) && c3) {
      UINT32 defP = 0, fund = 0, minP = 0, maxP = 0;
      if (SUCCEEDED(c3->GetSharedModeEnginePeriod(mix, &defP, &fund, &minP, &maxP)) && minP > 0) {
        wlog("shared engine period default=" + std::to_string(defP) + " min=" + std::to_string(minP) +
             " max=" + std::to_string(maxP) + " mixRate=" + std::to_string(mix->nSamplesPerSec));
        hr = c3->InitializeSharedAudioStream(AUDCLNT_STREAMFLAGS_EVENTCALLBACK, minP, mix, nullptr);
        if (SUCCEEDED(hr)) {
          UINT32 buf = 0;
          cl->GetBufferSize(&buf);
          if (buf > 0) {
            s->client = cl;
            s->bufferFrames = buf;
            s->periodFrames = minP;
            s->mode = "shared-lowlatency";
            s->formatName = std::to_string(s->sampleRate) + " Hz / " + (flt ? "32-bit float" : (bits == 16 ? "16-bit" : "24-bit"));
            s->latencyMs = (s->bufferFrames + s->periodFrames) * 1000.0 / s->sampleRate + 1.5;
            ok = true;
          }
        }
      }
      c3->Release();
    }

    if (!ok) {
      // Re-activate: a failed Initialize attempt may leave the client unusable.
      cl->Release();
      cl = nullptr;
      if (FAILED(s->device->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr, (void**)&cl)) || !cl) {
        CoTaskMemFree(mix);
        err = "无法重新激活音频客户端";
        return false;
      }
      REFERENCE_TIME defRaw = 0, minRaw = 0;
      cl->GetDevicePeriod(&defRaw, &minRaw);
      REFERENCE_TIME dur = (defRaw > 0 ? defRaw : 100000) * 2;
      hr = cl->Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_EVENTCALLBACK, dur, 0, mix, nullptr);
      if (SUCCEEDED(hr)) {
        UINT32 buf = 0;
        cl->GetBufferSize(&buf);
        if (buf > 0) {
          s->client = cl;
          s->bufferFrames = buf;
          s->periodFrames = buf > 1 ? buf / 2 : buf;
          s->mode = "shared";
          s->formatName = std::to_string(s->sampleRate) + " Hz / " + (flt ? "32-bit float" : (bits == 16 ? "16-bit" : "24-bit"));
          s->latencyMs = (s->bufferFrames + s->periodFrames) * 1000.0 / s->sampleRate + 2.0;
          ok = true;
        }
      }
    }
    CoTaskMemFree(mix);

    if (!ok) {
      cl->Release();
      err = "无法初始化 WASAPI 音频流";
      return false;
    }
  }

  s->mix.assign((size_t)s->bufferFrames * 2, 0.f);
  return true;
}

bool WasapiOut::start(RenderFn fn) {
  auto* s = impl_;
  if (!s->client) return false;
  s->fn = std::move(fn);
  s->event = CreateEventW(nullptr, FALSE, FALSE, nullptr);
  if (!s->event) return false;
  if (FAILED(s->client->SetEventHandle(s->event))) return false;
  if (FAILED(s->client->GetService(__uuidof(IAudioRenderClient), (void**)&s->render)) || !s->render)
    return false;
  s->stopReq.store(false);
  s->failed.store(false);
  s->thread = CreateThread(nullptr, 0, audioThread, s, 0, nullptr);
  if (!s->thread) return false;
  HRESULT hr = s->client->Start();
  return SUCCEEDED(hr);
}

void WasapiOut::stop() {
  auto* s = impl_;
  if (s->client) s->client->Stop();
  s->stopReq.store(true);
  if (s->event) SetEvent(s->event);
  if (s->thread) {
    WaitForSingleObject(s->thread, 2000);
    CloseHandle(s->thread);
    s->thread = nullptr;
  }
}
