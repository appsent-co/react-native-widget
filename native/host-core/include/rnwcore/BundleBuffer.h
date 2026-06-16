// jsi::Buffer factories for the JS bundle: bytes already in memory and a
// read-only mmap'd file (the low-footprint .hbc path).
//
// Hermes auto-detects source vs. bytecode from the buffer's magic header, so the
// same boot path serves both buffer kinds; these factories only differ in how
// the bytes are backed (an anonymous std::string copy vs. demand-paged,
// reclaimable file-backed pages).

#pragma once

#include <memory>
#include <string>

#include <jsi/jsi.h>

namespace rnwcore {

namespace jsi = facebook::jsi;

// Wraps bytes already in memory. `bytes` is moved into the StringBuffer, which
// owns it for the buffer's life.
inline std::shared_ptr<const jsi::Buffer> bufferFromBytes(std::string bytes) {
  return std::make_shared<jsi::StringBuffer>(std::move(bytes));
}

// mmap a file read-only (demand-paged, reclaimable pages). Returns nullptr if
// open/fstat/mmap fails or the file is empty. The returned buffer owns the
// mapping and munmaps it on destruction; Hermes retains the buffer for the
// runtime's lifetime, so the mapping stays valid until the runtime (and this
// shared_ptr) is destroyed.
std::shared_ptr<const jsi::Buffer> mmapFile(const std::string& path);

}  // namespace rnwcore
