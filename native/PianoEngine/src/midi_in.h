#pragma once
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <mmsystem.h>
#include <cstdint>
#include <string>

class VstHost;

// Optional direct winmm MIDI input for lowest-latency physical keyboard play.
class MidiInput {
public:
  explicit MidiInput(VstHost* host) : host_(host) {}
  ~MidiInput() { close(); }

  bool open(uint32_t deviceId, std::string& err);
  void close();
  bool isOpen() const { return handle_ != nullptr; }
  uint32_t deviceId() const { return deviceId_; }

private:
  static void CALLBACK callback(HMIDIIN h, UINT msg, DWORD_PTR inst, DWORD_PTR data1, DWORD_PTR data2);
  void onData(uint32_t packed);

  VstHost* host_ = nullptr;
  HMIDIIN handle_ = nullptr;
  uint32_t deviceId_ = 0;
};
