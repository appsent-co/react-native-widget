// Portable POSIX mmap-backed jsi::Buffer factory (open/fstat/mmap/munmap).
// Uses only POSIX headers, so it works on both Darwin and Android (Bionic).

#include "rnwcore/BundleBuffer.h"

#include <fcntl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

#include <cstddef>
#include <cstdint>

namespace rnwcore {

namespace {

// A jsi::Buffer backed by an mmap'd file: read-only, file-backed (clean) pages.
// Bytecode loaded this way is demand-paged and reclaimable rather than a dirty
// anonymous copy of the whole bundle, and Hermes can read functions in place.
// Hermes retains this buffer for the runtime's lifetime, so the mapping stays
// valid until the runtime (and the owning shared_ptr) is destroyed.
class MmapBuffer : public jsi::Buffer {
 public:
  static std::shared_ptr<const MmapBuffer> fromFile(const std::string& path) {
    int fd = open(path.c_str(), O_RDONLY);
    if (fd < 0) return nullptr;
    struct stat st {};
    if (fstat(fd, &st) != 0 || st.st_size <= 0) {
      close(fd);
      return nullptr;
    }
    const size_t size = static_cast<size_t>(st.st_size);
    void* addr = mmap(nullptr, size, PROT_READ, MAP_PRIVATE, fd, 0);
    close(fd);  // the mapping outlives the descriptor
    if (addr == MAP_FAILED) return nullptr;
    return std::shared_ptr<const MmapBuffer>(new MmapBuffer(addr, size));
  }
  size_t size() const override { return size_; }
  const uint8_t* data() const override {
    return static_cast<const uint8_t*>(addr_);
  }
  ~MmapBuffer() override {
    if (addr_) munmap(addr_, size_);
  }

 private:
  MmapBuffer(void* addr, size_t size) : addr_(addr), size_(size) {}
  void* addr_;
  size_t size_;
};

}  // namespace

std::shared_ptr<const jsi::Buffer> mmapFile(const std::string& path) {
  return MmapBuffer::fromFile(path);
}

}  // namespace rnwcore
