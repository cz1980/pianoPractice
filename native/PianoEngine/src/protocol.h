#pragma once
#include <cstdint>
#include <cstddef>

#pragma pack(push, 1)
struct EngineEvent {
  enum Type : uint8_t { Note = 0, CC = 1, AllOff = 2 };
  uint8_t type;
  uint8_t a;      // Note: pitch, CC: controller (129 = pitch bend)
  uint8_t c;      // channel 0..15
  uint16_t value; // Note: velocity 0..127, CC: 0..127 (pitch bend: 0..16383)
};
#pragma pack(pop)
