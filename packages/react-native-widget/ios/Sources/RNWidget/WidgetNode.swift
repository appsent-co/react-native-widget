// The native mirror of the JS `SerializedNode` contract (src/types.ts) — the
// iOS sibling of android/.../model/WidgetNode.kt. Decoded from the plain-JSON
// snapshot the renderer produces. The discriminator is `"kind"` (element|text),
// NOT `"type"` (which is the element's component name: View/Text/Button/...).

import CoreGraphics
import Foundation

/// A Yoga-computed layout box in points, relative to the parent. Attached by the
/// JS layout pass (src/layout); nil if the layout engine didn't run.
public struct Frame: Codable, Equatable, Sendable {
  public let left: CGFloat
  public let top: CGFloat
  public let width: CGFloat
  public let height: CGFloat

  public static let zero = Frame(left: 0, top: 0, width: 0, height: 0)
}

public enum WidgetNode: Decodable, Sendable {
  case element(ElementNode)
  case text(TextNode)

  private enum Kind: String, Decodable {
    case element, text
  }

  private enum CodingKeys: String, CodingKey {
    case kind
  }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    switch try c.decode(Kind.self, forKey: .kind) {
    case .element:
      self = .element(try ElementNode(from: decoder))
    case .text:
      self = .text(try TextNode(from: decoder))
    }
  }

  // Shared accessors so callers don't switch everywhere -----------------------

  public var tag: Int {
    switch self {
    case .element(let e): return e.tag
    case .text(let t): return t.tag
    }
  }

  public var layout: Frame? {
    switch self {
    case .element(let e): return e.layout
    case .text(let t): return t.layout
    }
  }

  /// Both text forms are measured leaves.
  public var isTextLeaf: Bool {
    switch RenderNode(self) {
    case .raw, .text: return true
    default: return false
    }
  }
}

public struct ElementNode: Decodable, Sendable {
  public let tag: Int
  public let type: String
  public let props: [String: JSONValue]
  public let children: [WidgetNode]
  public let layout: Frame?

  private enum CodingKeys: String, CodingKey {
    case tag, type, props, children, layout
  }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    tag = try c.decode(Int.self, forKey: .tag)
    type = try c.decode(String.self, forKey: .type)
    props = try c.decodeIfPresent([String: JSONValue].self, forKey: .props) ?? [:]
    children = try c.decodeIfPresent([WidgetNode].self, forKey: .children) ?? []
    layout = try c.decodeIfPresent(Frame.self, forKey: .layout)
  }
}

public struct TextNode: Decodable, Sendable {
  public let tag: Int
  public let text: String
  public let layout: Frame?
}

/// Project one wire node at a time. Containers keep their original children,
/// so this dispatch layer never has to copy or rebuild the snapshot tree.
enum RenderNode {
  case raw(TextNode)
  case text(ElementNode)
  case timer(ElementNode)
  case image(ElementNode)
  case box(ElementNode)

  init(_ node: WidgetNode) {
    switch node {
    case .text(let t): self = .raw(t)
    case .element(let e):
      switch e.type {
      case "Text": self = .text(e)
      case "Timer": self = .timer(e)
      case "Image": self = .image(e)
      default: self = .box(e)
      }
    }
  }
}

/// Parses the top-level `SerializedNode[]` snapshot (mirrors WidgetTree.parse).
public enum WidgetTree {
  public static func parse(_ json: String) -> [WidgetNode] {
    guard let data = json.data(using: .utf8) else { return [] }
    return (try? JSONDecoder().decode([WidgetNode].self, from: data)) ?? []
  }
}

/// A serializable reference to an action + its bound params, pulled from a
/// node's `action` prop (mirrors ActionDescriptor in src/actions.ts).
public struct ActionDescriptor: Sendable {
  public let name: String
  public let paramsJSON: String

  /// Decode from props["action"] = { name, params }.
  public init?(props: [String: JSONValue]) {
    guard let action = props["action"]?.objectValue,
          let name = action["name"]?.stringValue
    else { return nil }
    self.name = name
    if let params = action["params"], let data = try? JSONEncoder().encode(params),
       let s = String(data: data, encoding: .utf8) {
      self.paramsJSON = s
    } else {
      self.paramsJSON = "{}"
    }
  }
}
