#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <mmsystem.h>

#include "midi_in.h"
#include "protocol.h"
#include "vst_host.h"

#pragma comment(lib, "winmm.lib")

bool MidiInput::open(uint32_t deviceId, std::string& err) {
  close();
  const UINT devs = midiInGetNumDevs();
  if (deviceId >= devs) {
    err = "MIDI 输入设备不存在";
    return false;
  }
  MMRESULT r = midiInOpen(&handle_, deviceId, (DWORD_PTR)&MidiInput::callback, (DWORD_PTR)this,
                          CALLBACK_FUNCTION);
  if (r != MMSYSERR_NOERROR) {
    handle_ = nullptr;
    err = "无法打开 MIDI 输入设备，错误码 " + std::to_string((int)r);
    return false;
  }
  r = midiInStart(handle_);
  if (r != MMSYSERR_NOERROR) {
    midiInClose(handle_);
    handle_ = nullptr;
    err = "无法启动 MIDI 输入，错误码 " + std::to_string((int)r);
    return false;
  }
  deviceId_ = deviceId;
  return true;
}

void MidiInput::close() {
  if (!handle_) return;
  midiInReset(handle_);
  midiInClose(handle_);
  handle_ = nullptr;
}

void CALLBACK MidiInput::callback(HMIDIIN, UINT msg, DWORD_PTR inst, DWORD_PTR data1, DWORD_PTR) {
  if (msg != MIM_DATA) return;
  auto* self = reinterpret_cast<MidiInput*>(inst);
  if (self) self->onData((uint32_t)data1);
}

void MidiInput::onData(uint32_t packed) {
  if (!host_) return;
  const uint8_t status = (uint8_t)(packed & 0xFF);
  const uint8_t d1 = (uint8_t)((packed >> 8) & 0x7F);
  const uint8_t d2 = (uint8_t)((packed >> 16) & 0x7F);
  const uint8_t cmd = status & 0xF0;
  const uint8_t ch = status & 0x0F;

  EngineEvent e{};
  if (cmd == 0x90) {
    e.type = EngineEvent::Note;
    e.a = d1;
    e.c = ch;
    e.value = d2; // velocity 0 is treated as note off by the processor
    host_->pushMidiEvent(e);
  } else if (cmd == 0x80) {
    e.type = EngineEvent::Note;
    e.a = d1;
    e.c = ch;
    e.value = 0;
    host_->pushMidiEvent(e);
  } else if (cmd == 0xB0) {
    if (d1 == 120 || d1 == 123) {
      e.type = EngineEvent::AllOff;
      e.c = ch;
      e.value = 0;
      host_->pushMidiEvent(e);
    } else {
      e.type = EngineEvent::CC;
      e.a = d1;
      e.c = ch;
      e.value = d2;
      host_->pushMidiEvent(e);
    }
  } else if (cmd == 0xE0) {
    e.type = EngineEvent::CC;
    e.a = 129; // pitch bend
    e.c = ch;
    e.value = (uint16_t)(((uint16_t)d2 << 7) | d1);
    host_->pushMidiEvent(e);
  }
}
