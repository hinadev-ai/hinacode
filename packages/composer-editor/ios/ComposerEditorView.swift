import ExpoModulesCore
import UIKit

private struct Theme {
  var text = UIColor.label
  var placeholder = UIColor.placeholderText
  var token = UIColor.systemBlue
  var tokenBackground = UIColor.clear
  var codeBackground = UIColor.systemGray5
  var muted = UIColor.secondaryLabel
  var link = UIColor.systemBlue
  var caret = UIColor.systemBlue
}

/// Theme colors come from the app's palette, which uses `#rrggbb` and `rgba(r, g, b, a)`.
func parseCssColor(_ css: String) -> UIColor? {
  let value = css.trimmingCharacters(in: .whitespaces)
  if value.hasPrefix("#"), let hex = UInt32(value.dropFirst(), radix: 16), value.count == 7 {
    return UIColor(
      red: CGFloat((hex >> 16) & 0xff) / 255, green: CGFloat((hex >> 8) & 0xff) / 255,
      blue: CGFloat(hex & 0xff) / 255, alpha: 1)
  }
  guard value.hasPrefix("rgb"), let open = value.firstIndex(of: "("), let close = value.lastIndex(of: ")") else {
    return nil
  }
  let parts = value[value.index(after: open)..<close].split(separator: ",").compactMap {
    Double($0.trimmingCharacters(in: .whitespaces))
  }
  guard parts.count >= 3 else { return nil }
  return UIColor(
    red: parts[0] / 255, green: parts[1] / 255, blue: parts[2] / 255, alpha: parts.count > 3 ? parts[3] : 1)
}

/// A text view that takes Paste when the pasteboard holds images but no text, which UITextView refuses by default.
final class ImagePastingTextView: UITextView {
  var onPasteImages: (([URL]) -> Void)?
  /// What VoiceOver reads instead of the raw text, so a mention chip is read as its label rather than its token.
  var spokenText: String?

  override var accessibilityValue: String? {
    get { spokenText ?? super.accessibilityValue }
    set { super.accessibilityValue = newValue }
  }

  private var pastesImages: Bool { UIPasteboard.general.hasImages && !UIPasteboard.general.hasStrings }

  override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
    if action == #selector(paste(_:)), pastesImages { return true }
    return super.canPerformAction(action, withSender: sender)
  }

  override func paste(_ sender: Any?) {
    guard pastesImages, let onPasteImages else { return super.paste(sender) }
    let files = (UIPasteboard.general.images ?? []).compactMap { image -> URL? in
      let file = FileManager.default.temporaryDirectory.appendingPathComponent("pasted-\(UUID().uuidString).png")
      guard let data = image.pngData(), (try? data.write(to: file)) != nil else { return nil }
      return file
    }
    if !files.isEmpty { onPasteImages(files) }
  }
}

class ComposerEditorView: ExpoView, UITextViewDelegate {
  let onEditorChange = EventDispatcher()
  let onEditorSelection = EventDispatcher()
  let onEditorFocus = EventDispatcher()
  let onEditorBlur = EventDispatcher()
  let onEditorContentSize = EventDispatcher()
  let onEditorFormat = EventDispatcher()
  let onEditorPasteImages = EventDispatcher()

  private let layoutManager = ChipLayoutManager()
  let textView: ImagePastingTextView
  private let placeholderLabel = UILabel()
  private var theme = Theme()
  private var font = UIFont.systemFont(ofSize: 16)
  private var lineHeight: CGFloat = 0
  private var document: (value: String, decorations: [[String: Any]], eventCount: Int)?
  private var eventCount = 0
  private var applying = false
  private var contentHeight: CGFloat = -1
  private var requestedSelection: NSRange?
  private var formatActions: [(id: String, label: String)] = []
  private var previousSelection = NSRange(location: 0, length: 0)

  required init(appContext: AppContext? = nil) {
    let storage = NSTextStorage()
    let container = NSTextContainer(size: CGSize(width: 0, height: CGFloat.greatestFiniteMagnitude))
    container.widthTracksTextView = true
    container.lineFragmentPadding = 0
    storage.addLayoutManager(layoutManager)
    layoutManager.addTextContainer(container)
    textView = ImagePastingTextView(frame: .zero, textContainer: container)
    super.init(appContext: appContext)
    textView.onPasteImages = { [weak self] files in
      self?.onEditorPasteImages([
        "images": files.map { ["uri": $0.absoluteString, "fileName": $0.lastPathComponent] }
      ])
    }
    textView.delegate = self
    textView.backgroundColor = .clear
    textView.textContainerInset = .zero
    addSubview(textView)
    placeholderLabel.numberOfLines = 0
    textView.addSubview(placeholderLabel)
    applyBaseAttributes()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    textView.frame = bounds
    let inset = textView.textContainerInset
    placeholderLabel.frame = CGRect(
      x: inset.left, y: inset.top, width: bounds.width - inset.left - inset.right, height: font.lineHeight)
    reportContentHeight()
  }

  /// Takes the text and decorations JS rendered, unless the document predates the editor's latest edit.
  func setDocument(_ json: String) {
    guard let object = decode(json), let value = object["value"] as? String else { return }
    let next = (
      value: value, decorations: object["decorations"] as? [[String: Any]] ?? [],
      eventCount: object["eventCount"] as? Int ?? 0
    )
    document = next
    guard next.eventCount >= eventCount else { return }
    if textView.text != value { withoutEvents { replaceChanged(with: value) } }
    applyDecorations()
    let selection = (object["selection"] as? [String: Any]).map {
      NSRange(location: $0["start"] as? Int ?? 0, length: ($0["end"] as? Int ?? 0) - ($0["start"] as? Int ?? 0))
    }
    if selection != requestedSelection {
      requestedSelection = selection
      if let selection { select(start: selection.location, end: selection.location + selection.length) }
    }
    reportContentHeight()
  }

  func setFormatActions(_ json: String) {
    let parsed = json.data(using: .utf8).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [[String: Any]] }
    formatActions = (parsed ?? []).compactMap { action in
      guard let id = action["id"] as? String, let label = action["label"] as? String else { return nil }
      return (id: id, label: label)
    }
  }

  func textView(
    _ textView: UITextView, editMenuForTextIn range: NSRange, suggestedActions: [UIMenuElement]
  ) -> UIMenu? {
    guard range.length > 0, !formatActions.isEmpty else { return nil }
    let formats = formatActions.map { action in
      UIAction(title: action.label) { [weak self] _ in self?.format(action.id) }
    }
    return UIMenu(children: suggestedActions + formats)
  }

  private func format(_ action: String) {
    let selection = textView.selectedRange
    onEditorFormat(["action": action, "start": selection.location, "end": selection.location + selection.length])
  }

  func setIcons(_ json: String) {
    guard let object = decode(json) else { return }
    layoutManager.icons = object.compactMapValues { value in
      (value as? [[String: Any]])?.map { (path: IconPath.parse($0["d"] as? String ?? ""), fill: $0["fill"] as? Bool ?? false) }
    }
    applyDecorations()
  }

  func setTheme(_ json: String) {
    guard let object = decode(json) else { return }
    func color(_ key: String, _ fallback: UIColor) -> UIColor {
      (object[key] as? String).flatMap(parseCssColor) ?? fallback
    }
    let fallback = Theme()
    theme = Theme(
      text: color("text", fallback.text), placeholder: color("placeholder", fallback.placeholder),
      token: color("token", fallback.token), tokenBackground: color("tokenBackground", fallback.tokenBackground),
      codeBackground: color("codeBackground", fallback.codeBackground), muted: color("muted", fallback.muted),
      link: color("link", fallback.link), caret: color("caret", fallback.caret))
    textView.tintColor = theme.caret
    placeholderLabel.textColor = theme.placeholder
    layoutManager.iconColor = theme.token
    applyBaseAttributes()
    applyDecorations()
  }

  func setPlaceholder(_ text: String) {
    placeholderLabel.text = text
  }

  func setFontSize(_ size: CGFloat) {
    font = UIFont.systemFont(ofSize: size)
    placeholderLabel.font = font
    applyBaseAttributes()
    applyDecorations()
    reportContentHeight()
  }

  func setLineHeight(_ height: CGFloat) {
    lineHeight = height
    applyBaseAttributes()
    applyDecorations()
    reportContentHeight()
  }

  func setPadding(horizontal: CGFloat? = nil, vertical: CGFloat? = nil) {
    let inset = textView.textContainerInset
    let x = horizontal ?? inset.left
    let y = vertical ?? inset.top
    textView.textContainerInset = UIEdgeInsets(top: y, left: x, bottom: y, right: x)
    setNeedsLayout()
  }

  func select(start: Int, end: Int) {
    let length = (textView.text as NSString).length
    withoutEvents {
      textView.selectedRange = NSRange(location: min(start, length), length: max(0, min(end, length) - min(start, length)))
    }
  }

  func textViewDidChange(_ textView: UITextView) {
    placeholderLabel.isHidden = !textView.text.isEmpty
    if applying { return }
    self.textView.spokenText = nil
    eventCount += 1
    let selection = textView.selectedRange
    onEditorChange([
      "text": textView.text ?? "", "start": selection.location, "end": selection.location + selection.length,
      "eventCount": eventCount,
    ])
    reportContentHeight()
  }

  func textViewDidChangeSelection(_ textView: UITextView) {
    if applying { return }
    let selection = outsideMentions(textView.selectedRange)
    if selection != textView.selectedRange { withoutEvents { textView.selectedRange = selection } }
    if selection.length == 0, mentions.contains(where: { NSMaxRange($0) == selection.location }) {
      textView.typingAttributes = baseAttributes
    }
    previousSelection = selection
    onEditorSelection(["start": selection.location, "end": selection.location + selection.length])
  }

  func textViewDidBeginEditing(_ textView: UITextView) {
    onEditorFocus()
  }

  func textViewDidEndEditing(_ textView: UITextView) {
    onEditorBlur()
  }

  /// The mentions in the text, or none while JS has not yet decorated the latest edit.
  private var mentions: [NSRange] {
    guard let document, document.value == textView.text else { return [] }
    return document.decorations.compactMap { decoration in
      guard decoration["kind"] as? String == "mention", let start = decoration["start"] as? Int,
        let end = decoration["end"] as? Int, end > start
      else { return nil }
      return NSRange(location: start, length: end - start)
    }
  }

  /// Moves a caret inside a mention to an edge, the one it was heading for, and grows a selection to whole mentions.
  private func outsideMentions(_ selection: NSRange) -> NSRange {
    var start = selection.location
    var end = NSMaxRange(selection)
    for mention in mentions {
      let edges = (start: mention.location, end: NSMaxRange(mention))
      if selection.length == 0 {
        guard start > edges.start, start < edges.end else { continue }
        let previous = previousSelection.location
        let forward = previous <= edges.start || (previous < edges.end && start - edges.start > edges.end - start)
        start = forward ? edges.end : edges.start
        end = start
      } else {
        if start > edges.start, start < edges.end { start = edges.start }
        if end > edges.start, end < edges.end { end = edges.end }
      }
    }
    return NSRange(location: start, length: end - start)
  }

  private func withoutEvents(_ block: () -> Void) {
    applying = true
    defer { applying = false }
    block()
  }

  private func decode(_ json: String) -> [String: Any]? {
    json.data(using: .utf8).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
  }

  private var baseAttributes: [NSAttributedString.Key: Any] {
    let paragraph = NSMutableParagraphStyle()
    if lineHeight > 0 {
      paragraph.minimumLineHeight = lineHeight
      paragraph.maximumLineHeight = lineHeight
    }
    return [.font: font, .foregroundColor: theme.text, .paragraphStyle: paragraph]
  }

  private func applyBaseAttributes() {
    textView.typingAttributes = baseAttributes
    placeholderLabel.font = font
  }

  /// Replaces only the part that differs, so the caret and the attributes outside it survive.
  private func replaceChanged(with value: String) {
    let current = textView.text as NSString
    let next = value as NSString
    var prefix = 0
    while prefix < current.length, prefix < next.length, current.character(at: prefix) == next.character(at: prefix) {
      prefix += 1
    }
    var suffix = 0
    while suffix < current.length - prefix, suffix < next.length - prefix,
      current.character(at: current.length - 1 - suffix) == next.character(at: next.length - 1 - suffix)
    {
      suffix += 1
    }
    let replaced = NSRange(location: prefix, length: current.length - suffix - prefix)
    let inserted = next.substring(with: NSRange(location: prefix, length: next.length - suffix - prefix))
    textView.textStorage.replaceCharacters(
      in: replaced, with: NSAttributedString(string: inserted, attributes: baseAttributes))
    textView.selectedRange = NSRange(location: prefix + (inserted as NSString).length, length: 0)
    placeholderLabel.isHidden = !value.isEmpty
  }

  /// Restyles the whole text. Skipped while the keyboard composes, since changing attributes ends the composition.
  private func applyDecorations() {
    guard let document, document.value == textView.text, textView.markedTextRange == nil else { return }
    let storage = textView.textStorage
    let full = NSRange(location: 0, length: storage.length)
    let selection = textView.selectedRange
    withoutEvents {
      storage.beginEditing()
      storage.setAttributes(baseAttributes, range: full)
      for decoration in document.decorations { add(decoration, to: storage) }
      storage.endEditing()
      textView.selectedRange = selection
    }
    textView.spokenText = spokenText(document)
  }

  private func spokenText(_ document: (value: String, decorations: [[String: Any]], eventCount: Int)) -> String? {
    let labels = document.decorations.compactMap { decoration -> (range: NSRange, label: String)? in
      guard decoration["kind"] as? String == "mention", let label = decoration["label"] as? String,
        let start = decoration["start"] as? Int, let end = decoration["end"] as? Int
      else { return nil }
      return (NSRange(location: start, length: end - start), label)
    }
    guard !labels.isEmpty else { return nil }
    let text = NSMutableString(string: document.value)
    for mention in labels.sorted(by: { $0.range.location > $1.range.location })
    where mention.range.location >= 0 && mention.range.length > 0 && NSMaxRange(mention.range) <= text.length {
      text.replaceCharacters(in: mention.range, with: "@" + mention.label)
    }
    return text as String
  }

  private func add(_ decoration: [String: Any], to storage: NSTextStorage) {
    let start = min(decoration["start"] as? Int ?? 0, storage.length)
    let end = min(max(decoration["end"] as? Int ?? 0, start), storage.length)
    guard end > start else { return }
    let range = NSRange(location: start, length: end - start)
    switch decoration["kind"] as? String {
    case "token":
      storage.addAttribute(.foregroundColor, value: theme.token, range: range)
    case "muted":
      storage.addAttribute(.foregroundColor, value: theme.muted, range: range)
    case "code":
      storage.addAttribute(.backgroundColor, value: theme.codeBackground, range: range)
    case "strong":
      addTrait(.traitBold, to: range, in: storage)
    case "emphasis":
      addTrait(.traitItalic, to: range, in: storage)
    case "link":
      storage.addAttributes(
        [.foregroundColor: theme.link, .underlineStyle: NSUnderlineStyle.single.rawValue], range: range)
    case "chip":
      let icon = (decoration["icon"] as? String).flatMap { layoutManager.icons[$0] == nil ? nil : $0 }
      ChipLayoutManager.styleChip(
        range, icon: icon, in: storage, font: font, color: theme.token, background: theme.tokenBackground)
    case "mention":
      let icon = (decoration["icon"] as? String).flatMap { layoutManager.icons[$0] == nil ? nil : $0 }
      ChipLayoutManager.styleMention(
        range, icon: icon, label: decoration["label"] as? String ?? "", in: storage, font: font, color: theme.token,
        background: theme.tokenBackground)
    default:
      break
    }
  }

  private func addTrait(_ trait: UIFontDescriptor.SymbolicTraits, to range: NSRange, in storage: NSTextStorage) {
    storage.enumerateAttribute(.font, in: range) { value, run, _ in
      let current = value as? UIFont ?? font
      guard let descriptor = current.fontDescriptor.withSymbolicTraits(current.fontDescriptor.symbolicTraits.union(trait))
      else { return }
      storage.addAttribute(.font, value: UIFont(descriptor: descriptor, size: current.pointSize), range: run)
    }
  }

  private func reportContentHeight() {
    guard textView.bounds.width > 0 else { return }
    layoutManager.ensureLayout(for: textView.textContainer)
    let used = layoutManager.usedRect(for: textView.textContainer).height
    let height = ceil(used + textView.textContainerInset.top + textView.textContainerInset.bottom)
    if height == contentHeight { return }
    contentHeight = height
    onEditorContentSize(["height": height])
  }
}
