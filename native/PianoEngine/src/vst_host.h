#pragma once
#include <cstdint>
#include <string>
#include "protocol.h"

// Hosts a VST3 instrument in-process and renders audio on demand.
// Real-time contract: render() is called from the audio thread;
// pushEvent()/pushMidiEvent() are called from other threads (lock free).
class VstHost {
public:
  VstHost();
  ~VstHost();

  bool load(const std::string& pluginPath, double sampleRate, int maxBlock, std::string& err);
  void unload();

  void pushEvent(const EngineEvent& e);
  void pushMidiEvent(const EngineEvent& e);
  void render(float* interleavedStereo, uint32_t frames);

  double pluginLatencyMs() const;
  const std::string& pluginName() const;
  const std::string& pluginFormat() const;

private:
  struct Impl;
  Impl* impl_;
};
