//! 메모 HTML의 정화, 글자 추출, 제목, 태그 연결 규칙.
//!
//! 서버의 `apps/api/src/security/sanitize.ts`와 같은 결과를 내야 한다. 두 구현은
//! `tests/html-vectors.json`을 함께 기준으로 삼는다(`tests/desktop-html-parity.test.ts`).

use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

use html5ever::tendril::TendrilSink;
use html5ever::{local_name, ns, parse_fragment, ParseOpts, QualName};
use markup5ever_rcdom::{Handle, NodeData, RcDom};
use regex::Regex;
use url::Url;

use crate::tags::{extract_hashtags, normalize_tag, HASHTAG_RE};

#[derive(Debug, Clone, PartialEq)]
pub enum Node {
    Text(String),
    Element(Element),
}

#[derive(Debug, Clone, PartialEq)]
pub struct Element {
    pub tag: String,
    pub attrs: Vec<(String, String)>,
    pub children: Vec<Node>,
}

impl Element {
    pub fn attr(&self, name: &str) -> Option<&str> {
        self.attrs.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
    }

    fn set_attr(&mut self, name: &str, value: &str) {
        match self.attrs.iter_mut().find(|(k, _)| k == name) {
            Some((_, v)) => *v = value.to_string(),
            None => self.attrs.push((name.to_string(), value.to_string())),
        }
    }

    fn is_hashtag(&self) -> bool {
        self.tag == "span" && self.attr("data-type") == Some("hashtag")
    }

    fn text(&self) -> String {
        let mut out = String::new();
        collect_text(&self.children, &mut out);
        out
    }
}

fn collect_text(nodes: &[Node], out: &mut String) {
    for node in nodes {
        match node {
            Node::Text(t) => out.push_str(t),
            Node::Element(el) => collect_text(&el.children, out),
        }
    }
}

// ---------------------------------------------------------------- 읽기와 쓰기

/// 이보다 깊이 중첩된 요소는 글자만 남긴다.
const MAX_DEPTH: usize = 200;
const VOID_TAGS: [&str; 5] = ["br", "hr", "img", "input", "col"];
/// 안의 글자까지 버리는 요소
const DROPPED_WITH_TEXT: [&str; 14] = [
    "script", "style", "textarea", "option", "noscript", "iframe", "object", "embed", "template",
    "svg", "math", "xmp", "noembed", "noframes",
];

pub fn parse(html: &str) -> Vec<Node> {
    let context = QualName::new(None, ns!(html), local_name!("div"));
    let dom = parse_fragment(RcDom::default(), ParseOpts::default(), context, vec![], false).one(html);
    let mut out = Vec::new();
    if let Some(root) = dom.document.children.borrow().first() {
        for child in root.children.borrow().iter() {
            convert(child, 0, &mut out);
        }
    }
    out
}

fn convert(handle: &Handle, depth: usize, out: &mut Vec<Node>) {
    match &handle.data {
        NodeData::Text { contents } => push_text(out, &contents.borrow()),
        NodeData::Element { name, attrs, .. } => {
            let tag = name.local.to_string();
            if DROPPED_WITH_TEXT.contains(&tag.as_str()) {
                return;
            }
            if depth >= MAX_DEPTH {
                push_text(out, &handle_text(handle));
                return;
            }
            let mut children = Vec::new();
            for child in handle.children.borrow().iter() {
                convert(child, depth + 1, &mut children);
            }
            let attrs = attrs
                .borrow()
                .iter()
                .map(|a| (a.name.local.to_string(), a.value.to_string()))
                .collect();
            out.push(Node::Element(Element { tag, attrs, children }));
        }
        _ => {}
    }
}

fn handle_text(root: &Handle) -> String {
    let mut out = String::new();
    let mut stack = vec![root.clone()];
    while let Some(node) = stack.pop() {
        match &node.data {
            NodeData::Text { contents } => out.push_str(&contents.borrow()),
            NodeData::Element { name, .. } if DROPPED_WITH_TEXT.contains(&&*name.local) => {}
            _ => stack.extend(node.children.borrow().iter().rev().cloned()),
        }
    }
    out
}

fn push_text(out: &mut Vec<Node>, text: &str) {
    if let Some(Node::Text(prev)) = out.last_mut() {
        prev.push_str(text);
    } else if !text.is_empty() {
        out.push(Node::Text(text.to_string()));
    }
}

fn escape(s: &str, attribute: bool, out: &mut String) {
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '\u{a0}' => out.push_str("&nbsp;"),
            '"' if attribute => out.push_str("&quot;"),
            '<' if !attribute => out.push_str("&lt;"),
            '>' if !attribute => out.push_str("&gt;"),
            _ => out.push(c),
        }
    }
}

pub fn serialize(nodes: &[Node]) -> String {
    let mut out = String::new();
    write_nodes(nodes, &mut out);
    out
}

fn write_nodes(nodes: &[Node], out: &mut String) {
    for node in nodes {
        match node {
            Node::Text(t) => escape(t, false, out),
            Node::Element(el) => {
                out.push('<');
                out.push_str(&el.tag);
                for (k, v) in &el.attrs {
                    out.push(' ');
                    out.push_str(k);
                    out.push_str("=\"");
                    escape(v, true, out);
                    out.push('"');
                }
                out.push('>');
                if !VOID_TAGS.contains(&el.tag.as_str()) {
                    write_nodes(&el.children, out);
                    out.push_str("</");
                    out.push_str(&el.tag);
                    out.push('>');
                }
            }
        }
    }
}

// ---------------------------------------------------------------- 정화

const ALLOWED_TAGS: [&str; 34] = [
    "h1", "h2", "h3", "p", "br", "hr", "strong", "b", "em", "i", "u", "s", "del", "strike", "sub",
    "sup", "blockquote", "pre", "code", "ul", "ol", "li", "label", "input", "div", "span", "mark",
    "a", "img", "table", "colgroup", "col", "thead", "tbody",
];
const ALLOWED_TABLE_TAGS: [&str; 4] = ["tfoot", "tr", "th", "td"];

static COLOR_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"^(?:#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})|rgb\(\s*[0-9]{1,3}\s*,\s*[0-9]{1,3}\s*,\s*[0-9]{1,3}\s*\)|rgba\(\s*[0-9]{1,3}\s*,\s*[0-9]{1,3}\s*,\s*[0-9]{1,3}\s*,\s*(?:0|1|0?\.[0-9]+)\s*\)|transparent|inherit)$",
    )
    .unwrap()
});
static FONT_SIZE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:1[0-9]|2[0-9]|3[0-6])px$|^(?:0\.[789]|1(?:\.[0-9]+)?|2(?:\.[0-5])?)(?:em|rem)$").unwrap()
});
static WIDTH_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[0-9]{1,4}(?:px|%)$").unwrap());
static LANGUAGE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^language-[a-z0-9_+-]{1,32}$").unwrap());
static BARE_URL_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)https?://\S+").unwrap());

pub fn is_uuid(value: &str) -> bool {
    value.len() == 36 && uuid::Uuid::try_parse(value).is_ok()
}

fn is_allowed_style(prop: &str, value: &str) -> bool {
    match prop {
        "text-align" => matches!(value, "left" | "center" | "right" | "justify"),
        "color" | "background-color" => COLOR_RE.is_match(value),
        "font-size" => FONT_SIZE_RE.is_match(value),
        "width" | "min-width" => WIDTH_RE.is_match(value),
        _ => false,
    }
}

fn filter_style(style: &str) -> String {
    style
        .split(';')
        .filter_map(|decl| decl.split_once(':'))
        .map(|(prop, value)| (prop.trim(), value.trim()))
        .filter(|(prop, value)| is_allowed_style(prop, value))
        .map(|(prop, value)| format!("{prop}:{value}"))
        .collect::<Vec<_>>()
        .join(";")
}

fn is_safe_href(href: &str) -> bool {
    let compact: String = href.chars().filter(|c| *c > ' ').collect();
    let lower = compact.to_lowercase();
    if lower.starts_with("//") || lower.starts_with("\\\\") || lower.starts_with("/\\") {
        return false;
    }
    let scheme_end = lower.find(':');
    match scheme_end {
        Some(i) if lower[..i].chars().all(|c| c.is_ascii_alphanumeric() || ".+-".contains(c)) => {
            matches!(&lower[..i], "http" | "https" | "mailto")
        }
        _ => true,
    }
}

fn limit_utf16(s: &str, max: usize) -> String {
    let mut used = 0;
    s.chars()
        .take_while(|c| {
            used += c.len_utf16();
            used <= max
        })
        .collect()
}

fn pick(el: &Element, names: &[&str]) -> Vec<(String, String)> {
    el.attrs.iter().filter(|(k, _)| names.contains(&k.as_str())).cloned().collect()
}

/// 허용 목록에 맞춰 요소의 이름과 속성을 정한다.
fn clean_element(el: &Element) -> (String, Vec<(String, String)>) {
    let set = |k: &str, v: &str| (k.to_string(), v.to_string());
    let bare_span = || ("span".to_string(), Vec::new());
    let mut attrs = match el.tag.as_str() {
        "a" => {
            let href = el.attr("href").unwrap_or("").trim().to_string();
            let lower = href.to_lowercase();
            if href.is_empty() || ["javascript:", "vbscript:", "data:"].iter().any(|s| lower.starts_with(s)) {
                return bare_span();
            }
            let mut attrs = Vec::new();
            if is_safe_href(&href) {
                attrs.push(set("href", &href));
            }
            attrs.push(set("target", "_blank"));
            attrs.push(set("rel", "noopener noreferrer nofollow"));
            attrs
        }
        "input" => {
            if el.attr("type") != Some("checkbox") {
                return bare_span();
            }
            let mut attrs = vec![set("type", "checkbox")];
            if el.attr("checked").is_some() {
                attrs.push(set("checked", "checked"));
            }
            attrs
        }
        "img" => {
            let id = el.attr("data-attachment-id").unwrap_or("").trim();
            if !is_uuid(id) {
                return bare_span();
            }
            let mut attrs = vec![set("data-attachment-id", id)];
            for name in ["alt", "title"] {
                if let Some(v) = el.attr(name).filter(|v| !v.is_empty()) {
                    attrs.push(set(name, &limit_utf16(v, 300)));
                }
            }
            if let Some(w) = el.attr("width") {
                if (1..=4).contains(&w.len()) && w.bytes().all(|b| b.is_ascii_digit()) {
                    attrs.push(set("width", w));
                }
            }
            if let Some(w) = el.attr("data-width").filter(|w| WIDTH_RE.is_match(w)) {
                attrs.push(set("data-width", w));
            }
            attrs
        }
        "code" => match el.attr("class").filter(|c| LANGUAGE_RE.is_match(c)) {
            Some(c) => vec![set("class", c)],
            None => Vec::new(),
        },
        "span" if el.is_hashtag() => {
            let mut attrs = vec![set("data-type", "hashtag")];
            if let Some(id) = el.attr("data-tag-id").filter(|v| is_uuid(v)) {
                attrs.push(set("data-tag-id", id));
            }
            if let Some(path) = el.attr("data-tag-path").filter(|v| !v.is_empty()) {
                attrs.push(set("data-tag-path", &limit_utf16(path, 520)));
            }
            attrs
        }
        "pre" => pick(el, &["class", "style"]),
        "ul" => pick(el, &["data-type", "style"]),
        "li" => pick(el, &["data-type", "data-checked", "style"]),
        "mark" => pick(el, &["data-color", "style"]),
        "th" | "td" => pick(el, &["colspan", "rowspan", "colwidth", "style"]),
        _ => pick(el, &["style"]),
    };
    attrs.retain_mut(|(k, v)| {
        if k == "style" {
            *v = filter_style(v);
            return !v.is_empty();
        }
        true
    });
    (el.tag.clone(), attrs)
}

fn sanitize_nodes(nodes: Vec<Node>, out: &mut Vec<Node>) {
    for node in nodes {
        match node {
            Node::Text(t) => push_text(out, &t),
            Node::Element(el) => {
                let known = ALLOWED_TAGS.contains(&el.tag.as_str())
                    || ALLOWED_TABLE_TAGS.contains(&el.tag.as_str());
                if !known {
                    sanitize_nodes(el.children, out);
                    continue;
                }
                let (tag, attrs) = clean_element(&el);
                let mut children = Vec::new();
                sanitize_nodes(el.children, &mut children);
                if tag == "span" && attrs.is_empty() && children.is_empty() {
                    continue;
                }
                out.push(Node::Element(Element { tag, attrs, children }));
            }
        }
    }
}

pub fn sanitize(html: &str) -> Vec<Node> {
    let mut out = Vec::new();
    sanitize_nodes(parse(html), &mut out);
    out
}

// ---------------------------------------------------------------- 글자와 제목

const BLOCK_TAGS: [&str; 11] =
    ["p", "div", "h1", "h2", "h3", "blockquote", "pre", "hr", "ul", "ol", "table"];

#[derive(Default)]
struct TextWriter {
    lines: Vec<String>,
    current: String,
}

impl TextWriter {
    fn flush(&mut self) {
        let mut collapsed = String::new();
        let mut in_gap = false;
        for c in self.current.chars() {
            if c == ' ' || c == '\t' {
                if !in_gap {
                    collapsed.push(' ');
                }
                in_gap = true;
            } else {
                collapsed.push(c);
                in_gap = false;
            }
        }
        let line = collapsed.trim();
        if !line.is_empty() {
            self.lines.push(line.to_string());
        }
        self.current.clear();
    }

    fn visit(&mut self, nodes: &[Node]) {
        for node in nodes {
            let el = match node {
                Node::Text(t) => {
                    self.current.push_str(t);
                    continue;
                }
                Node::Element(el) => el,
            };
            match el.tag.as_str() {
                "br" => self.flush(),
                "td" | "th" => {
                    self.visit(&el.children);
                    self.current.push_str(" | ");
                }
                "tr" => {
                    self.visit(&el.children);
                    let trimmed = self.current.trim_end();
                    let kept = trimmed.strip_suffix('|').map_or(self.current.as_str(), str::trim_end);
                    self.current = kept.to_string();
                    self.flush();
                }
                "li" => {
                    match el.attr("data-checked") {
                        Some("true") => self.current.push_str("[x] "),
                        Some("false") => self.current.push_str("[ ] "),
                        _ => {}
                    }
                    self.visit(&el.children);
                    self.flush();
                }
                tag if BLOCK_TAGS.contains(&tag) => {
                    if self.current != "[x] " && self.current != "[ ] " {
                        self.flush();
                    }
                    self.visit(&el.children);
                    self.flush();
                }
                _ => self.visit(&el.children),
            }
        }
    }
}

pub fn plain_text(nodes: &[Node]) -> String {
    let mut w = TextWriter::default();
    w.visit(nodes);
    w.flush();
    w.lines.join("\n")
}

pub fn inline_attachment_ids(nodes: &[Node]) -> Vec<String> {
    fn walk(nodes: &[Node], ids: &mut Vec<String>) {
        for node in nodes {
            let Node::Element(el) = node else { continue };
            if el.tag == "img" {
                if let Some(id) = el.attr("data-attachment-id") {
                    if !ids.iter().any(|x| x == id) {
                        ids.push(id.to_string());
                    }
                }
            }
            walk(&el.children, ids);
        }
    }
    let mut ids = Vec::new();
    walk(nodes, &mut ids);
    ids
}

pub fn is_meaningful(nodes: &[Node]) -> bool {
    !inline_attachment_ids(nodes).is_empty() || !plain_text(nodes).trim().is_empty()
}

fn first_link(nodes: &[Node]) -> Option<(String, String)> {
    for node in nodes {
        let Node::Element(el) = node else { continue };
        if el.tag == "a" {
            if let Some(href) = el.attr("href") {
                return Some((el.text().trim().to_string(), href.to_string()));
            }
        }
        if let Some(found) = first_link(&el.children) {
            return Some(found);
        }
    }
    None
}

fn url_title(raw: &str) -> String {
    let title = match Url::parse(raw) {
        Ok(u) => {
            let path = if u.path() == "/" { "" } else { u.path() };
            format!("{}{}", u.host_str().unwrap_or(""), path)
        }
        Err(_) => raw.to_string(),
    };
    limit_utf16(&title, 120)
}

/// 본문 첫 줄, 링크, 첫 파일명 순서로 제목을 고른다. 쓸 것이 없으면 None이다.
pub fn auto_title(nodes: &[Node], text: &str, first_filename: Option<&str>) -> Option<String> {
    static TAG_TOKEN_RE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"#[\p{L}\p{N}_\-+]+(?:/[\p{L}\p{N}_\-+]+)*").unwrap());
    static ONLY_URL_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^https?://\S+$").unwrap());

    let lines: Vec<&str> = text.split('\n').map(str::trim).filter(|l| !l.is_empty()).collect();
    for line in &lines {
        let without_tags = TAG_TOKEN_RE.replace_all(line, "").trim().to_string();
        if !without_tags.is_empty() && !ONLY_URL_RE.is_match(&without_tags) {
            return Some(limit_utf16(&without_tags, 120));
        }
    }
    if let Some((label, href)) = first_link(nodes) {
        if !label.is_empty() && label != href {
            return Some(limit_utf16(&label, 120));
        }
        return Some(url_title(&href));
    }
    if let Some(url) = lines.iter().find_map(|l| BARE_URL_RE.find(l)) {
        return Some(url_title(url.as_str()));
    }
    if let Some(line) = lines.first() {
        return Some(limit_utf16(line, 120));
    }
    first_filename.map(str::trim).filter(|f| !f.is_empty()).map(|f| limit_utf16(f, 120))
}

// ---------------------------------------------------------------- 태그

#[derive(Debug, Default, PartialEq)]
pub struct BodyTags {
    pub ids: Vec<String>,
    pub paths: Vec<String>,
}

fn push_unique(list: &mut Vec<String>, value: String) {
    if !list.contains(&value) {
        list.push(value);
    }
}

fn hashtag_path(el: &Element) -> String {
    let attr = el.attr("data-tag-path").map(str::trim).filter(|p| !p.is_empty());
    match attr {
        Some(p) => p.to_string(),
        None => el.text().trim().trim_start_matches('#').to_string(),
    }
}

pub fn body_tags(nodes: &[Node], include_plain_text: bool) -> BodyTags {
    /// 태그 칩은 모으면서 빼고, 코드와 주소는 글자 검색에서 제외한다.
    fn strip(nodes: &[Node], tags: &mut BodyTags) -> Vec<Node> {
        let mut out = Vec::new();
        for node in nodes {
            match node {
                Node::Text(t) => push_text(&mut out, t),
                Node::Element(el) if el.is_hashtag() => {
                    let path = hashtag_path(el);
                    match el.attr("data-tag-id").filter(|id| is_uuid(id)) {
                        Some(id) => push_unique(&mut tags.ids, id.to_string()),
                        None if !path.is_empty() => push_unique(&mut tags.paths, path),
                        None => {}
                    }
                    push_text(&mut out, " ");
                }
                Node::Element(el) => {
                    let children = strip(&el.children, tags);
                    let text = el.text().to_lowercase();
                    let is_url = el.tag == "a"
                        && (text.contains("http://") || text.contains("https://") || text.contains("www."));
                    if is_url {
                        push_text(&mut out, " ");
                    } else if el.tag != "pre" && el.tag != "code" {
                        out.push(Node::Element(Element { children, ..el.clone() }));
                    }
                }
            }
        }
        out
    }

    let mut tags = BodyTags::default();
    let rest = strip(nodes, &mut tags);
    if include_plain_text {
        for path in extract_hashtags(&plain_text(&rest)) {
            push_unique(&mut tags.paths, path);
        }
    }
    tags
}

/// 태그 ID와 전체 경로를 서로 찾는 표
#[derive(Debug, Default)]
pub struct TagIndex {
    path_by_id: HashMap<String, String>,
    id_by_normalized: HashMap<String, String>,
}

impl TagIndex {
    pub fn insert(&mut self, id: &str, full_path: &str) {
        self.path_by_id.insert(id.to_string(), full_path.to_string());
        self.id_by_normalized.insert(normalize_tag(full_path), id.to_string());
    }
    pub fn path(&self, id: &str) -> Option<&str> {
        self.path_by_id.get(id).map(String::as_str)
    }
    pub fn id(&self, path: &str) -> Option<&str> {
        self.id_by_normalized.get(&normalize_tag(path)).map(String::as_str)
    }
}

fn hashtag_node(id: &str, path: &str) -> Node {
    Node::Element(Element {
        tag: "span".into(),
        attrs: vec![
            ("data-type".into(), "hashtag".into()),
            ("data-tag-id".into(), id.into()),
            ("data-tag-path".into(), path.into()),
        ],
        children: vec![Node::Text(format!("#{path}"))],
    })
}

/// 태그 칩을 지금의 태그 이름에 맞추고, 필요하면 글자로 쓴 `#태그`를 칩으로 바꾼다.
/// 지워진 태그의 칩은 없애서 다시 살아나지 않게 한다.
pub fn bind_hashtags(nodes: Vec<Node>, index: &TagIndex, bind_plain_text: bool) -> Vec<Node> {
    let mut out = Vec::new();
    for node in nodes {
        match node {
            Node::Text(t) if bind_plain_text => bind_text(&t, index, &mut out),
            Node::Text(t) => push_text(&mut out, &t),
            Node::Element(mut el) if el.is_hashtag() => {
                let id = el.attr("data-tag-id").map(str::to_string);
                let found = match &id {
                    Some(id) if index.path(id).is_some() => Some(id.clone()),
                    _ => index.id(&hashtag_path(&el)).map(str::to_string),
                };
                match found {
                    Some(found) => {
                        let path = index.path(&found).unwrap_or_default().to_string();
                        el.set_attr("data-tag-id", &found);
                        el.set_attr("data-tag-path", &path);
                        el.children = vec![Node::Text(format!("#{path}"))];
                        out.push(Node::Element(el));
                    }
                    None if id.is_none() => out.push(Node::Element(el)),
                    None => {}
                }
            }
            Node::Element(mut el) => {
                let plain = bind_plain_text && !matches!(el.tag.as_str(), "pre" | "code" | "a");
                el.children = bind_hashtags(el.children, index, plain);
                out.push(Node::Element(el));
            }
        }
    }
    out
}

fn bind_text(text: &str, index: &TagIndex, out: &mut Vec<Node>) {
    let mut last = 0;
    for cap in HASHTAG_RE.captures_iter(text) {
        let (whole, prefix, body) = (cap.get(0).unwrap(), &cap[1], &cap[2]);
        let Some(id) = index.id(body) else { continue };
        push_text(out, &text[last..whole.start()]);
        push_text(out, prefix);
        out.push(hashtag_node(id, index.path(id).unwrap_or_default()));
        last = whole.end();
    }
    push_text(out, &text[last..]);
}

/// 태그만 있는 줄은 본문에서 빼고 위쪽 태그 줄에만 보여 준다.
pub fn strip_standalone_hashtags(nodes: Vec<Node>) -> Vec<Node> {
    /// (태그가 있는지, 태그 말고 다른 것이 없는지)
    fn inspect(nodes: &[Node]) -> (bool, bool) {
        let mut has = false;
        for node in nodes {
            match node {
                Node::Text(t) if t.trim().is_empty() => {}
                Node::Text(_) => return (has, false),
                Node::Element(el) if el.tag == "br" => {}
                Node::Element(el) if el.is_hashtag() => has = true,
                Node::Element(el)
                    if matches!(el.tag.as_str(), "strong" | "b" | "em" | "i" | "u" | "s" | "span" | "mark") =>
                {
                    let (sub_has, sub_only) = inspect(&el.children);
                    if !sub_only {
                        return (has, false);
                    }
                    has |= sub_has;
                }
                Node::Element(_) => return (has, false),
            }
        }
        (has, true)
    }
    nodes
        .into_iter()
        .filter(|node| match node {
            Node::Element(el) if matches!(el.tag.as_str(), "p" | "div" | "h1" | "h2" | "h3") => {
                inspect(&el.children) != (true, true)
            }
            _ => true,
        })
        .collect()
}

/// 저장소에 없는 첨부를 가리키는 이미지를 없앤다.
pub fn keep_known_images(nodes: Vec<Node>, known: &HashSet<String>) -> Vec<Node> {
    nodes
        .into_iter()
        .filter_map(|node| match node {
            Node::Element(el) if el.tag == "img" => el
                .attr("data-attachment-id")
                .is_some_and(|id| known.contains(id))
                .then_some(Node::Element(el)),
            Node::Element(mut el) => {
                el.children = keep_known_images(el.children, known);
                Some(Node::Element(el))
            }
            text => Some(text),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_the_server_rules() {
        let raw = include_str!("../tests/html-vectors.json");
        let file: serde_json::Value = serde_json::from_str(raw).unwrap();
        let mut index = TagIndex::default();
        index.insert(file["tag"]["id"].as_str().unwrap(), file["tag"]["fullPath"].as_str().unwrap());

        let mut failures = Vec::new();
        for case in file["cases"].as_array().unwrap() {
            let nodes = sanitize(case["input"].as_str().unwrap());
            let bound = bind_hashtags(nodes.clone(), &index, true);
            let tags = |plain| {
                let t = body_tags(&nodes, plain);
                serde_json::json!({ "tagIds": t.ids, "tagPaths": t.paths })
            };
            let text = plain_text(&nodes);
            let actual = [
                ("sanitized", serde_json::json!(serialize(&nodes))),
                ("title", serde_json::json!(auto_title(&nodes, &text, None))),
                ("text", serde_json::json!(text)),
                ("meaningful", serde_json::json!(is_meaningful(&nodes))),
                ("inlineIds", serde_json::json!(inline_attachment_ids(&nodes))),
                ("tags", tags(true)),
                ("structuredTags", tags(false)),
                ("boundAutosave", serde_json::json!(serialize(&bind_hashtags(nodes.clone(), &index, false)))),
                ("bound", serde_json::json!(serialize(&bound))),
                ("stripped", serde_json::json!(serialize(&strip_standalone_hashtags(bound)))),
            ];
            for (key, value) in actual {
                if case[key] != value {
                    failures.push(format!("{} / {key}\n  서버: {}\n  앱:   {value}", case["name"], case[key]));
                }
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn sanitizing_twice_changes_nothing() {
        let raw = include_str!("../tests/html-vectors.json");
        let file: serde_json::Value = serde_json::from_str(raw).unwrap();
        for case in file["cases"].as_array().unwrap() {
            // 주소를 지운 <a>는 다시 정화하면 <span>이 된다. 서버도 같다.
            if case["name"] == "links" {
                continue;
            }
            let once = serialize(&sanitize(case["input"].as_str().unwrap()));
            assert_eq!(serialize(&sanitize(&once)), once);
        }
    }

    #[test]
    fn survives_deep_nesting() {
        let html = format!("{}끝{}", "<div>".repeat(3_000), "</div>".repeat(3_000));
        assert_eq!(plain_text(&sanitize(&html)), "끝");
    }

    #[test]
    fn drops_images_of_unknown_attachments() {
        let id = "22222222-2222-4222-8222-222222222222";
        let nodes = sanitize(&format!("<p>글</p><img data-attachment-id=\"{id}\">"));
        assert_eq!(serialize(&keep_known_images(nodes.clone(), &HashSet::new())), "<p>글</p>");
        assert_eq!(keep_known_images(nodes.clone(), &HashSet::from([id.to_string()])), nodes);
    }
}
