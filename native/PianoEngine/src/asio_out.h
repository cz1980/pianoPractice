#pragma once
#include <cstdint>
#include <functional>
#include <string>

// Low-latency ASIO output (used when an ASIO driver is installed).
// Mirrors the WasapiOut interface so the engine can fall back cleanly.
class AsioOut {
public:
  struct Impl;
  using RenderFn = std::function<void(float* interleavedStereo, uint32_t frames)>;
  AsioOut();
  ~AsioOut();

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
