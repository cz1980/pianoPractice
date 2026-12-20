#pragma once
#include <atomic>
#include <cstdint>

// Single-producer / single-consumer lock-free ring.
template <typename T, uint32_t N>
class SpscRing {
  static_assert((N & (N - 1)) == 0, "capacity must be a power of two");
public:
  bool push(const T& v) {
    const uint32_t w = write_.load(std::memory_order_relaxed);
    const uint32_t next = (w + 1) & (N - 1);
    if (next == read_.load(std::memory_order_acquire)) return false;
    buf_[w] = v;
    write_.store(next, std::memory_order_release);
    return true;
  }
  bool pop(T& v) {
    const uint32_t r = read_.load(std::memory_order_relaxed);
    if (r == write_.load(std::memory_order_acquire)) return false;
    v = buf_[r];
    read_.store((r + 1) & (N - 1), std::memory_order_release);
    return true;
  }
  void clear() {
    read_.store(0, std::memory_order_relaxed);
    write_.store(0, std::memory_order_relaxed);
  }
private:
  T buf_[N];
  std::atomic<uint32_t> write_{0};
  std::atomic<uint32_t> read_{0};
};
