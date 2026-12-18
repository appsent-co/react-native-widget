// Forces Xcode to link the C++ standard library (libc++) into this WidgetKit
// extension target.
//
// The target is otherwise pure Swift, but it statically links the RNWidget pod
// (the vendored Yoga + the platform-neutral host-core, both C++). Their std::*
// symbols (e.g. std::logic_error / std::length_error) need libc++ at link time,
// and Xcode only links the C++ runtime into a target that itself compiles at
// least one C++/ObjC++ translation unit. This otherwise-empty .mm is that unit.
//
// Scaffolded by the @appsent-co/react-native-widget config plugin (written only
// when missing). Safe to delete only if you add your own C/ObjC++ source.
