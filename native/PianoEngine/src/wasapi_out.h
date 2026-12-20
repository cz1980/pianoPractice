#pragma once
#include <cstdint>
#include <functional>
#include <string>

// Low-latency WASAPI stereo output.
// Tries exclusive mode first (shared-floating point / PCM16 / PCM24), then
// shared mode with the smallest engine period supported by the driver.
// Friendly name (UTF-8) of the current default playback endpoint.
std::string defaultAudioDeviceName();

class WasapiOut {
public:
  struct Impl;
  using RenderFn = std::function<void(float* interleavedStereo, uint32_t frames)>;
  WasapiOut();
  ~WasapiOut();

  bool prepare(const std::string& deviceMatch, std::string& err);
  bool start(RenderFn fn);
  void stop();

  int sampleRate() const;
  uint32_t periodFrames() const;
  uint32_t bufferFrames() const;
  double latencyMs() const;
  const std::string& mode() const;
  const std::string& deviceName() const;
  const std::string& formatName() const;

private:
  Impl* impl_;
};
