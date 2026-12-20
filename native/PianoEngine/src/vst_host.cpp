#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>

#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <string>
#include <vector>

#include "pluginterfaces/base/funknown.h"
#include "pluginterfaces/base/fplatform.h"
#include "pluginterfaces/base/ipluginbase.h"
#include "pluginterfaces/base/ustring.h"
#include "pluginterfaces/gui/iplugview.h"
#include "pluginterfaces/vst/ivstaudioprocessor.h"
#include "pluginterfaces/vst/ivstcomponent.h"
#include "pluginterfaces/vst/ivsteditcontroller.h"
#include "pluginterfaces/vst/ivstevents.h"
#include "pluginterfaces/vst/ivsthostapplication.h"
#include "pluginterfaces/vst/ivstmessage.h"
#include "pluginterfaces/vst/ivstmidicontrollers.h"
#include "pluginterfaces/vst/ivstparameterchanges.h"
#include "pluginterfaces/vst/ivstprocesscontext.h"
#include "pluginterfaces/vst/vstspeaker.h"

#include "public.sdk/source/vst/hosting/eventlist.h"
#include "public.sdk/source/vst/hosting/hostclasses.h"
#include "public.sdk/source/vst/hosting/module.h"
#include "public.sdk/source/vst/hosting/parameterchanges.h"

#include "ring.h"
#include "vst_host.h"

using namespace Steinberg;
using namespace Steinberg::Vst;

namespace {

inline bool iidIs(const TUID a, const TUID b) {
  return std::memcmp(a, b, sizeof(TUID)) == 0;
}

bool debugOn() {
  static int v = -1;
  if (v < 0) v = std::getenv("PIANOENGINE_DEBUG") ? 1 : 0;
  return v != 0;
}

void vdbg(const std::string& msg) {
  if (debugOn()) {
    std::fprintf(stderr, "[vst] %s\n", msg.c_str());
    std::fflush(stderr);
  }
}

// Minimal IComponentHandler / IComponentHandler2 / IPlugFrame implementation.
class HostHandler : public IComponentHandler, public IComponentHandler2, public IPlugFrame {
public:
  HostHandler() : refs_(1) {}
  ~HostHandler() = default;

  // IComponentHandler
  tresult PLUGIN_API beginEdit(ParamID) override { return kResultOk; }
  tresult PLUGIN_API performEdit(ParamID, ParamValue) override { return kResultOk; }
  tresult PLUGIN_API endEdit(ParamID) override { return kResultOk; }
  tresult PLUGIN_API restartComponent(int32) override { return kResultOk; }

  // IComponentHandler2
  tresult PLUGIN_API setDirty(TBool) override { return kResultOk; }
  tresult PLUGIN_API requestOpenEditor(FIDString) override { return kResultOk; }
  tresult PLUGIN_API startGroupEdit() override { return kResultOk; }
  tresult PLUGIN_API finishGroupEdit() override { return kResultOk; }

  // IPlugFrame
  tresult PLUGIN_API resizeView(IPlugView*, ViewRect*) override { return kResultOk; }

  // FUnknown
  tresult PLUGIN_API queryInterface(const TUID _iid, void** obj) override {
    if (!obj) return kInvalidArgument;
    if (iidIs(_iid, INLINE_UID_OF(IComponentHandler)))
      *obj = static_cast<IComponentHandler*>(this);
    else if (iidIs(_iid, INLINE_UID_OF(IComponentHandler2)))
      *obj = static_cast<IComponentHandler2*>(this);
    else if (iidIs(_iid, INLINE_UID_OF(IPlugFrame)))
      *obj = static_cast<IPlugFrame*>(this);
    else if (iidIs(_iid, FUnknown::iid))
      *obj = static_cast<IComponentHandler*>(this);
    else {
      *obj = nullptr;
      return kNoInterface;
    }
    addRef();
    return kResultOk;
  }
  uint32 PLUGIN_API addRef() override { return (uint32)++refs_; }
  uint32 PLUGIN_API release() override {
    int32 left = --refs_;
    if (left == 0) {
      delete this;
      return 0;
    }
    return (uint32)left;
  }

private:
  std::atomic<int32> refs_;
};

} // namespace

struct VstHost::Impl {
  VST3::Hosting::Module::Ptr module;
  IPtr<HostApplication> hostApp;
  IPtr<HostHandler> handler;
  IPtr<IComponent> component;
  IPtr<IEditController> controller;
  IPtr<IAudioProcessor> processor;
  IPtr<IMidiMapping> midiMapping;

  std::string pluginName;
  std::string pluginFormat;
  bool controllerIsComponent = false;

  double sampleRate = 48000.0;
  int maxBlock = 512;
  int outBusCount = 0;
  std::vector<int> outChannels; // channels per output bus

  // pending events
  SpscRing<EngineEvent, 1024> ctlEvents;
  SpscRing<EngineEvent, 512> midiEvents;

  EventList inEvents{256};
  EventList outEvents{64};
  ParameterChanges inParams{32};
  ParameterChanges outParams{32};

  // parameter mapping: [channel 0..15][controller 0..129]
  static constexpr int kCtrlCount = 130;
  std::array<std::array<ParamID, kCtrlCount>, 16> ccMap;
  std::array<std::array<bool, 128>, 16> activeNotes;

  // audio buffers (planar, one vector per output bus)
  std::vector<std::vector<float>> buffers;
  std::vector<std::vector<float*>> busPtrs;
  std::vector<AudioBusBuffers> busBuffers;
  ProcessContext context{};
  int64 samplePos = 0;
  double latencySamples = 0;
  bool ready = false;

  Impl() {
    for (auto& row : ccMap) row.fill(kNoParamId);
    for (auto& row : activeNotes) row.fill(false);
  }

  ~Impl() { unload(); }

  void unload() {
    ready = false;
    if (processor && component) {
      processor->setProcessing(false);
      component->setActive(false);
    }
    if (controller) controller->setComponentHandler(nullptr);
    // disconnect
    if (component && controller && !controllerIsComponent) {
      IConnectionPoint* a = nullptr;
      IConnectionPoint* b = nullptr;
      if (component->queryInterface(INLINE_UID_OF(IConnectionPoint), (void**)&a) == kResultOk && a) {
        if (controller->queryInterface(INLINE_UID_OF(IConnectionPoint), (void**)&b) == kResultOk && b) {
          a->disconnect(b);
          b->disconnect(a);
          b->release();
        }
        a->release();
      }
    }
    if (controller && !controllerIsComponent) {
      controller->terminate();
    }
    controller = nullptr;
    if (component) {
      component->terminate();
      component = nullptr;
    }
    controllerIsComponent = false;
    processor = nullptr;
    midiMapping = nullptr;
    handler = nullptr;
    hostApp = nullptr;
    module = nullptr;
  }

  void addParamEvent(const EngineEvent& e) {
    const int ch = e.c < 16 ? e.c : 0;
    const int cc = e.a;
    if (cc < 0 || cc >= kCtrlCount) return;
    const ParamID pid = ccMap[ch][cc];
    if (pid == kNoParamId) return;
    ParamValue norm = 0.0;
    if (cc == kPitchBend) {
      norm = (double)e.value / 16383.0;
    } else {
      norm = (double)(e.value > 127 ? 127 : e.value) / 127.0;
    }
    int32 idx = 0;
    IParamValueQueue* q = inParams.addParameterData(pid, idx);
    if (q) {
      int32 pt = 0;
      q->addPoint(0, norm, pt);
    }
  }

  void addNoteEvent(const EngineEvent& e, bool on) {
    const int ch = e.c < 16 ? e.c : 0;
    const int pitch = e.a & 127;
    if (pitch >= 128) return;
    if (on) {
      activeNotes[ch][pitch] = true;
      Event ev{};
      ev.busIndex = 0;
      ev.sampleOffset = 0;
      ev.ppqPosition = 0;
      ev.flags = Event::kIsLive;
      ev.type = Event::kNoteOnEvent;
      ev.noteOn.channel = (int16)ch;
      ev.noteOn.pitch = (int16)pitch;
      ev.noteOn.tuning = 0.f;
      ev.noteOn.velocity = (float)e.value / 127.f;
      ev.noteOn.length = 0;
      ev.noteOn.noteId = -1;
      inEvents.addEvent(ev);
    } else {
      activeNotes[ch][pitch] = false;
      Event ev{};
      ev.busIndex = 0;
      ev.sampleOffset = 0;
      ev.ppqPosition = 0;
      ev.flags = Event::kIsLive;
      ev.type = Event::kNoteOffEvent;
      ev.noteOff.channel = (int16)ch;
      ev.noteOff.pitch = (int16)pitch;
      ev.noteOff.velocity = 0.f;
      ev.noteOff.noteId = -1;
      ev.noteOff.tuning = 0.f;
      inEvents.addEvent(ev);
    }
  }

  void allNotesOff(int ch) {
    for (int p = 0; p < 128; ++p) {
      if (activeNotes[ch][p]) {
        EngineEvent e{};
        e.type = EngineEvent::Note;
        e.a = (uint8_t)p;
        e.c = (uint8_t)ch;
        e.value = 0;
        addNoteEvent(e, false);
      }
    }
  }

  void drainEvent(const EngineEvent& e) {
    switch (e.type) {
      case EngineEvent::Note:
        if (e.value == 0)
          addNoteEvent(e, false);
        else
          addNoteEvent(e, true);
        break;
      case EngineEvent::CC:
        addParamEvent(e);
        break;
      case EngineEvent::AllOff: {
        int ch = e.c < 16 ? e.c : 0;
        if (e.c == 255 || e.c >= 16) {
          for (int c = 0; c < 16; ++c) allNotesOff(c);
        } else {
          allNotesOff(ch);
        }
        break;
      }
    }
  }

  void drainEvents() {
    EngineEvent e;
    while (ctlEvents.pop(e)) drainEvent(e);
    while (midiEvents.pop(e)) drainEvent(e);
  }
};

VstHost::VstHost() : impl_(new Impl()) {}
VstHost::~VstHost() { delete impl_; }

const std::string& VstHost::pluginName() const { return impl_->pluginName; }
const std::string& VstHost::pluginFormat() const { return impl_->pluginFormat; }
double VstHost::pluginLatencyMs() const {
  return impl_->sampleRate > 0 ? impl_->latencySamples * 1000.0 / impl_->sampleRate : 0.0;
}

void VstHost::unload() { impl_->unload(); }
void VstHost::pushEvent(const EngineEvent& e) { impl_->ctlEvents.push(e); }
void VstHost::pushMidiEvent(const EngineEvent& e) { impl_->midiEvents.push(e); }

bool VstHost::load(const std::string& pluginPath, double sampleRate, int maxBlock, std::string& err) {
  auto* s = impl_;
  s->unload();
  s->sampleRate = sampleRate;
  s->maxBlock = std::max(1, maxBlock);

  VST3::Hosting::Module::Ptr mod = VST3::Hosting::Module::create(pluginPath, err);
  if (!mod) {
    if (err.empty()) err = "无法加载 VST3 插件";
    return false;
  }
  s->module = mod;

  const auto& factory = mod->getFactory();
  VST3::Hosting::ClassInfo selected;
  bool found = false;
  for (const auto& ci : factory.classInfos()) {
    if (ci.category() == kVstAudioEffectClass) {
      // Prefer an instrument class when several are exposed.
      bool isInstrument = false;
      for (const auto& sub : ci.subCategories())
        if (sub.find("Instrument") != std::string::npos) isInstrument = true;
      if (!found || isInstrument) {
        selected = ci;
        found = true;
        s->pluginName = ci.name();
        s->pluginFormat = ci.vendor() + " " + ci.version();
        if (isInstrument) break;
      }
    }
  }
  if (!found) {
    err = "插件中没有可用的 VST3 乐器";
    s->module = nullptr;
    return false;
  }

  vdbg("using class: " + s->pluginName + " / " + s->pluginFormat);
  s->hostApp = owned(new HostApplication());
  s->handler = owned(new HostHandler());

  s->component = factory.createInstance<IComponent>(selected.ID());
  if (!s->component) {
    err = "无法创建 VST3 组件";
    s->module = nullptr;
    return false;
  }
  if (s->component->initialize(s->hostApp) != kResultOk) {
    err = "插件初始化失败";
    s->component = nullptr;
    s->module = nullptr;
    return false;
  }

  // Controller: either implemented by the component itself or a separate class.
  {
    IEditController* ctrl = nullptr;
    if (s->component->queryInterface(INLINE_UID_OF(IEditController), (void**)&ctrl) == kResultOk && ctrl) {
      s->controller = owned(ctrl);
      s->controllerIsComponent = true;
    } else {
      TUID ctrlCid{};
      if (s->component->getControllerClassId(ctrlCid) == kResultOk) {
        if (factory.get()->createInstance(ctrlCid, INLINE_UID_OF(IEditController), (void**)&ctrl) == kResultOk && ctrl) {
          s->controller = owned(ctrl);
          if (s->controller->initialize(s->hostApp) != kResultOk) {
            err = "插件控制器初始化失败";
            s->unload();
            return false;
          }
        }
      }
    }
  }
  if (s->controller) {
    s->controller->setComponentHandler(s->handler);
    if (!s->controllerIsComponent) {
      IConnectionPoint* a = nullptr;
      IConnectionPoint* b = nullptr;
      if (s->component->queryInterface(INLINE_UID_OF(IConnectionPoint), (void**)&a) == kResultOk && a) {
        if (s->controller->queryInterface(INLINE_UID_OF(IConnectionPoint), (void**)&b) == kResultOk && b) {
          a->connect(b);
          b->connect(a);
          b->release();
        }
        a->release();
      }
    }
    IMidiMapping* mm = nullptr;
    if (s->controller->queryInterface(INLINE_UID_OF(IMidiMapping), (void**)&mm) == kResultOk && mm)
      s->midiMapping = owned(mm);
  }

  IAudioProcessor* proc = nullptr;
  if (s->component->queryInterface(INLINE_UID_OF(IAudioProcessor), (void**)&proc) != kResultOk || !proc) {
    err = "插件不支持音频处理";
    s->unload();
    return false;
  }
  s->processor = owned(proc);

  if (s->processor->canProcessSampleSize(kSample32) != kResultOk) {
    err = "插件不支持 32 位浮点处理";
    s->unload();
    return false;
  }

  // Keep the plugin's own per-bus channel arrangements.
  s->outBusCount = s->component->getBusCount(kAudio, kOutput);
  vdbg("audio out buses=" + std::to_string(s->outBusCount) + " in buses=" +
       std::to_string(s->component->getBusCount(kAudio, kInput)) + " event in=" +
       std::to_string(s->component->getBusCount(kEvent, kInput)));
  if (s->outBusCount <= 0) {
    err = "插件没有音频输出总线";
    s->unload();
    return false;
  }
  s->outChannels.clear();
  for (int i = 0; i < s->outBusCount; ++i) {
    BusInfo info{};
    int ch = 2;
    if (s->component->getBusInfo(kAudio, kOutput, i, info) == kResultOk)
      ch = info.channelCount > 0 ? info.channelCount : 2;
    s->outChannels.push_back(ch);
    s->component->activateBus(kAudio, kOutput, i, true);
  }
  if (s->component->getBusCount(kEvent, kInput) > 0) s->component->activateBus(kEvent, kInput, 0, true);

  ProcessSetup setup{};
  setup.processMode = kRealtime;
  setup.symbolicSampleSize = kSample32;
  setup.maxSamplesPerBlock = s->maxBlock;
  setup.sampleRate = s->sampleRate;
  if (s->processor->setupProcessing(setup) != kResultOk) {
    err = "插件不接受音频处理设置";
    s->unload();
    return false;
  }

  // Prepare audio destination buffers (Pianoteq exposes a main stereo bus plus
  // several stereo microphone buses; every bus needs valid buffers).
  s->buffers.assign(s->outBusCount, {});
  s->busPtrs.assign(s->outBusCount, {});
  s->busBuffers.assign(s->outBusCount, AudioBusBuffers{});
  for (int b = 0; b < s->outBusCount; ++b) {
    const int ch = s->outChannels[b];
    s->buffers[b].assign((size_t)s->maxBlock * (size_t)ch, 0.f);
    s->busPtrs[b].resize((size_t)ch);
    for (int c = 0; c < ch; ++c)
      s->busPtrs[b][(size_t)c] = s->buffers[b].data() + (size_t)c * (size_t)s->maxBlock;
    s->busBuffers[b].numChannels = ch;
    s->busBuffers[b].channelBuffers32 = s->busPtrs[b].data();
    s->busBuffers[b].silenceFlags = 0;
  }

  if (s->component->setActive(true) != kResultOk) {
    err = "无法激活 VST3 插件";
    s->unload();
    return false;
  }
  if (s->processor->setProcessing(true) != kResultOk) {
    err = "无法启动 VST3 处理";
    s->unload();
    return false;
  }

  // Build MIDI CC -> parameter mapping.
  int mapped = 0;
  if (s->midiMapping) {
    for (int ch = 0; ch < 16; ++ch) {
      for (int cc = 0; cc < Impl::kCtrlCount; ++cc) {
        ParamID pid = kNoParamId;
        if (s->midiMapping->getMidiControllerAssignment(0, (int16)ch, (CtrlNumber)cc, pid) == kResultOk) {
          s->ccMap[ch][cc] = pid;
          ++mapped;
        }
      }
    }
  }
  vdbg("cc mappings=" + std::to_string(mapped) + " (sustain ch0=" + std::to_string((int)s->ccMap[0][64]) + ")");

  s->latencySamples = (double)s->processor->getLatencySamples();
  vdbg("plugin latency samples=" + std::to_string(s->latencySamples) + " maxBlock=" + std::to_string(s->maxBlock));
  s->samplePos = 0;
  s->context = ProcessContext{};
  s->context.sampleRate = s->sampleRate;
  s->context.tempo = 120.0;
  s->context.timeSigNumerator = 4;
  s->context.timeSigDenominator = 4;
  s->context.state = ProcessContext::kPlaying | ProcessContext::kContTimeValid | ProcessContext::kTempoValid |
                     ProcessContext::kTimeSigValid;
  s->ready = true;
  return true;
}

void VstHost::render(float* out, uint32_t frames) {
  auto* s = impl_;
  if (!s->ready || !s->processor) {
    std::memset(out, 0, (size_t)frames * 2 * sizeof(float));
    return;
  }

  uint32_t offset = 0;
  bool first = true;
  while (offset < frames) {
    const uint32_t n = std::min<uint32_t>((uint32_t)s->maxBlock, frames - offset);
    s->inEvents.clear();
    s->outEvents.clear();
    s->inParams.clearQueue();
    s->outParams.clearQueue();
    if (first) {
      s->drainEvents();
      first = false;
    }

    for (int b = 0; b < s->outBusCount; ++b) {
      const int ch = s->outChannels[b];
      std::memset(s->buffers[b].data(), 0, sizeof(float) * (size_t)ch * n);
      s->busBuffers[b].numChannels = ch;
      s->busBuffers[b].channelBuffers32 = s->busPtrs[b].data();
      s->busBuffers[b].silenceFlags = 0;
    }

    s->context.projectTimeSamples = s->samplePos;
    s->context.continousTimeSamples = s->samplePos;

    ProcessData data{};
    data.processMode = kRealtime;
    data.symbolicSampleSize = kSample32;
    data.numSamples = (int32)n;
    data.numInputs = 0;
    data.inputs = nullptr;
    data.numOutputs = s->outBusCount;
    data.outputs = s->busBuffers.data();
    data.inputParameterChanges = &s->inParams;
    data.outputParameterChanges = &s->outParams;
    data.inputEvents = &s->inEvents;
    data.outputEvents = &s->outEvents;
    data.processContext = &s->context;

    s->processor->process(data);
    s->samplePos += n;

    const float* L = s->buffers[0].data();
    const float* R = s->outChannels[0] > 1 ? L + s->maxBlock : L;
    for (uint32_t i = 0; i < n; ++i) {
      float l = L[i];
      float r = R[i];
      if (!(l == l)) l = 0.f;
      if (!(r == r)) r = 0.f;
      out[(offset + i) * 2] = l;
      out[(offset + i) * 2 + 1] = r;
    }
    offset += n;
  }
}
