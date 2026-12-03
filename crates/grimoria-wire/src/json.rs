//! Strict JSON parsing and ECMAScript-compatible serialization.

use core::fmt;
use core::fmt::Write as _;
use std::collections::HashSet;

use ryu_js::Buffer;

use crate::wtf16::Wtf16;

/// Machine-readable code for every contract failure.
pub const CONTRACT_VIOLATION_CODE: &str = "engine-contract-violation";

/// A wire failure. Offsets are byte offsets in the input.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum WireError {
    Syntax {
        offset: usize,
        message: &'static str,
    },
    DuplicateKey {
        offset: usize,
    },
    NonFiniteNumber {
        offset: usize,
    },
    Limit {
        kind: &'static str,
        max: usize,
        actual: usize,
    },
    ContractViolation {
        message: String,
    },
}

impl WireError {
    /// Stable machine category, independent of the human message.
    pub fn kind(&self) -> &'static str {
        match self {
            Self::Syntax { .. } => "syntax",
            Self::DuplicateKey { .. } => "duplicate-key",
            Self::NonFiniteNumber { .. } => "non-finite-number",
            Self::Limit { .. } => "limit",
            Self::ContractViolation { .. } => "contract",
        }
    }

    /// Serializes the failure as a machine-readable response.
    pub fn to_failure_json(&self) -> String {
        let mut fields = vec![
            (
                Wtf16::from_utf8("code"),
                Value::String(Wtf16::from_utf8(CONTRACT_VIOLATION_CODE)),
            ),
            (
                Wtf16::from_utf8("kind"),
                Value::String(Wtf16::from_utf8(self.kind())),
            ),
            (
                Wtf16::from_utf8("message"),
                Value::String(Wtf16::from_utf8(&self.to_string())),
            ),
        ];
        match self {
            Self::Syntax { offset, .. }
            | Self::DuplicateKey { offset }
            | Self::NonFiniteNumber { offset } => {
                fields.push((Wtf16::from_utf8("offset"), Value::Number(*offset as f64)))
            }
            Self::Limit { kind, max, actual } => {
                fields.push((
                    Wtf16::from_utf8("limitKind"),
                    Value::String(Wtf16::from_utf8(kind)),
                ));
                fields.push((Wtf16::from_utf8("max"), Value::Number(*max as f64)));
                fields.push((Wtf16::from_utf8("actual"), Value::Number(*actual as f64)));
            }
            Self::ContractViolation { .. } => {}
        }
        Value::Object(fields).to_wire()
    }
}

impl fmt::Display for WireError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Syntax { offset, message } => {
                write!(formatter, "invalid JSON at byte {offset}: {message}")
            }
            Self::DuplicateKey { offset } => {
                write!(formatter, "duplicate object key at byte {offset}")
            }
            Self::NonFiniteNumber { offset } => {
                write!(formatter, "non-finite number at byte {offset}")
            }
            Self::Limit { kind, max, actual } => {
                write!(formatter, "{kind} limit {max} exceeded by {actual}")
            }
            Self::ContractViolation { message } => formatter.write_str(message),
        }
    }
}

/// A canonical JSON value with ordered object entries.
#[derive(Clone, Debug, PartialEq)]
pub enum Value {
    Null,
    Bool(bool),
    Number(f64),
    String(Wtf16),
    Array(Vec<Value>),
    Object(Vec<(Wtf16, Value)>),
}

/// Parser limits. Defaults accept every committed legacy save and journal.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Limits {
    pub max_input_bytes: usize,
    pub max_depth: usize,
    pub max_collection_entries: usize,
    pub max_nodes: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            max_input_bytes: 16 * 1024 * 1024,
            max_depth: 256,
            max_collection_entries: 100_000,
            max_nodes: 1_000_000,
        }
    }
}

/// Node count, depth and largest collection of one value tree.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ValueShape {
    pub nodes: usize,
    pub max_depth: usize,
    pub max_collection: usize,
}

impl Value {
    /// Checks the structural [`Limits`] with the same traversal order as a
    /// parse: depth, nodes and collection entries.
    ///
    /// Byte size, duplicate keys and non-finite numbers are the caller's or the
    /// serializer's concern. This walk avoids the tree allocation of a
    /// reparse.
    pub fn check_limits(&self, limits: &Limits) -> Result<ValueShape, WireError> {
        let mut nodes = 0;
        let mut max_depth = 0;
        let mut max_collection = 0;
        check_limits_at(
            self,
            0,
            limits,
            &mut nodes,
            &mut max_depth,
            &mut max_collection,
        )?;
        Ok(ValueShape {
            nodes,
            max_depth,
            max_collection,
        })
    }

    /// Measures this value without enforcing any limit.
    pub fn shape(&self) -> ValueShape {
        let mut shape = ValueShape::default();
        shape_at(self, 0, &mut shape);
        shape
    }

    /// Parses strict JSON. Duplicate keys and non-finite numbers are rejected.
    pub fn parse(input: &str) -> Result<Self, WireError> {
        Self::parse_with_limits(input, &Limits::default())
    }

    /// Parses strict JSON under explicit limits.
    pub fn parse_with_limits(input: &str, limits: &Limits) -> Result<Self, WireError> {
        if input.len() > limits.max_input_bytes {
            return Err(WireError::Limit {
                kind: "input-bytes",
                max: limits.max_input_bytes,
                actual: input.len(),
            });
        }
        let mut parser = Parser {
            input,
            bytes: input.as_bytes(),
            index: 0,
            limits,
            nodes: 0,
        };
        let value = parser.value(0)?;
        parser.whitespace();
        if parser.index != parser.bytes.len() {
            return Err(parser.syntax("trailing input"));
        }
        Ok(value)
    }

    /// Serializes in the stored object order.
    pub fn to_wire(&self) -> String {
        self.render(false)
    }

    /// Serializes with UTF-16 sorted object keys.
    pub fn to_canonical(&self) -> String {
        self.render(true)
    }

    /// Serializes with the exact v0.14.0 TypeScript canonical order.
    pub fn to_legacy_canonical(&self) -> String {
        let mut output = String::new();
        write_value_legacy(&mut output, self);
        output
    }

    fn render(&self, canonical: bool) -> String {
        let mut output = String::new();
        write_value(&mut output, self, canonical);
        output
    }
}

struct Parser<'a> {
    input: &'a str,
    bytes: &'a [u8],
    index: usize,
    limits: &'a Limits,
    nodes: usize,
}

impl Parser<'_> {
    fn syntax(&self, message: &'static str) -> WireError {
        WireError::Syntax {
            offset: self.index,
            message,
        }
    }

    fn whitespace(&mut self) {
        while matches!(
            self.bytes.get(self.index),
            Some(b' ' | b'\n' | b'\r' | b'\t')
        ) {
            self.index += 1;
        }
    }

    fn value(&mut self, depth: usize) -> Result<Value, WireError> {
        if depth > self.limits.max_depth {
            return Err(WireError::Limit {
                kind: "depth",
                max: self.limits.max_depth,
                actual: depth,
            });
        }
        self.nodes += 1;
        if self.nodes > self.limits.max_nodes {
            return Err(WireError::Limit {
                kind: "nodes",
                max: self.limits.max_nodes,
                actual: self.nodes,
            });
        }
        self.whitespace();
        match self.bytes.get(self.index).copied() {
            Some(b'n') => {
                self.literal("null")?;
                Ok(Value::Null)
            }
            Some(b't') => {
                self.literal("true")?;
                Ok(Value::Bool(true))
            }
            Some(b'f') => {
                self.literal("false")?;
                Ok(Value::Bool(false))
            }
            Some(b'"') => Ok(Value::String(self.string()?)),
            Some(b'[') => self.array(depth),
            Some(b'{') => self.object(depth),
            Some(b'-' | b'0'..=b'9') => self.number(),
            _ => Err(self.syntax("expected a value")),
        }
    }

    fn literal(&mut self, literal: &str) -> Result<(), WireError> {
        if self.input[self.index..].starts_with(literal) {
            self.index += literal.len();
            Ok(())
        } else {
            Err(self.syntax("invalid literal"))
        }
    }

    fn array(&mut self, depth: usize) -> Result<Value, WireError> {
        self.index += 1;
        let mut values = Vec::new();
        self.whitespace();
        if self.bytes.get(self.index) == Some(&b']') {
            self.index += 1;
            return Ok(Value::Array(values));
        }
        loop {
            if values.len() >= self.limits.max_collection_entries {
                return Err(WireError::Limit {
                    kind: "collection-entries",
                    max: self.limits.max_collection_entries,
                    actual: values.len() + 1,
                });
            }
            values.push(self.value(depth + 1)?);
            self.whitespace();
            match self.bytes.get(self.index) {
                Some(b',') => {
                    self.index += 1;
                    self.whitespace();
                }
                Some(b']') => {
                    self.index += 1;
                    return Ok(Value::Array(values));
                }
                _ => return Err(self.syntax("expected ',' or ']'")),
            }
        }
    }

    fn object(&mut self, depth: usize) -> Result<Value, WireError> {
        self.index += 1;
        let mut entries: Vec<(Wtf16, Value)> = Vec::new();
        let mut seen = HashSet::new();
        self.whitespace();
        if self.bytes.get(self.index) == Some(&b'}') {
            self.index += 1;
            return Ok(Value::Object(entries));
        }
        loop {
            self.whitespace();
            if self.bytes.get(self.index) != Some(&b'"') {
                return Err(self.syntax("expected an object key"));
            }
            let key_offset = self.index;
            let key = self.string()?;
            if entries.len() >= self.limits.max_collection_entries {
                return Err(WireError::Limit {
                    kind: "collection-entries",
                    max: self.limits.max_collection_entries,
                    actual: entries.len() + 1,
                });
            }
            if !seen.insert(key.clone()) {
                return Err(WireError::DuplicateKey { offset: key_offset });
            }
            self.whitespace();
            if self.bytes.get(self.index) != Some(&b':') {
                return Err(self.syntax("expected ':'"));
            }
            self.index += 1;
            let value = self.value(depth + 1)?;
            entries.push((key, value));
            self.whitespace();
            match self.bytes.get(self.index) {
                Some(b',') => {
                    self.index += 1;
                }
                Some(b'}') => {
                    self.index += 1;
                    return Ok(Value::Object(entries));
                }
                _ => return Err(self.syntax("expected ',' or '}'")),
            }
        }
    }

    fn number(&mut self) -> Result<Value, WireError> {
        let start = self.index;
        if self.bytes.get(self.index) == Some(&b'-') {
            self.index += 1;
        }
        match self.bytes.get(self.index) {
            Some(b'0') => self.index += 1,
            Some(b'1'..=b'9') => {
                self.index += 1;
                while matches!(self.bytes.get(self.index), Some(b'0'..=b'9')) {
                    self.index += 1;
                }
            }
            _ => return Err(self.syntax("invalid number")),
        }
        if self.bytes.get(self.index) == Some(&b'.') {
            self.index += 1;
            self.digits()?;
        }
        if matches!(self.bytes.get(self.index), Some(b'e' | b'E')) {
            self.index += 1;
            if matches!(self.bytes.get(self.index), Some(b'+' | b'-')) {
                self.index += 1;
            }
            self.digits()?;
        }
        let token = &self.input[start..self.index];
        let number = token
            .parse::<f64>()
            .map_err(|_| self.syntax("invalid number"))?;
        if !number.is_finite() {
            return Err(WireError::NonFiniteNumber { offset: start });
        }
        Ok(Value::Number(number))
    }

    fn digits(&mut self) -> Result<(), WireError> {
        let start = self.index;
        while matches!(self.bytes.get(self.index), Some(b'0'..=b'9')) {
            self.index += 1;
        }
        if self.index == start {
            Err(self.syntax("expected a digit"))
        } else {
            Ok(())
        }
    }

    fn string(&mut self) -> Result<Wtf16, WireError> {
        self.index += 1;
        let mut text = Wtf16::new();
        loop {
            let Some(byte) = self.bytes.get(self.index).copied() else {
                return Err(self.syntax("unterminated string"));
            };
            match byte {
                b'"' => {
                    self.index += 1;
                    return Ok(text);
                }
                b'\\' => {
                    self.index += 1;
                    self.escape(&mut text)?;
                }
                0x00..=0x1F => return Err(self.syntax("unescaped control character")),
                0x20..=0x7F => {
                    text.push_unit(u16::from(byte));
                    self.index += 1;
                }
                _ => {
                    let character = self.input[self.index..]
                        .chars()
                        .next()
                        .ok_or_else(|| self.syntax("invalid UTF-8"))?;
                    let mut units = [0u16; 2];
                    for unit in character.encode_utf16(&mut units) {
                        text.push_unit(*unit);
                    }
                    self.index += character.len_utf8();
                }
            }
        }
    }

    fn escape(&mut self, text: &mut Wtf16) -> Result<(), WireError> {
        let Some(byte) = self.bytes.get(self.index).copied() else {
            return Err(self.syntax("unterminated escape"));
        };
        self.index += 1;
        match byte {
            b'"' => text.push_unit(b'"'.into()),
            b'\\' => text.push_unit(b'\\'.into()),
            b'/' => text.push_unit(b'/'.into()),
            b'b' => text.push_unit(0x08),
            b'f' => text.push_unit(0x0C),
            b'n' => text.push_unit(0x0A),
            b'r' => text.push_unit(0x0D),
            b't' => text.push_unit(0x09),
            b'u' => text.push_unit(self.hex4()?),
            _ => return Err(self.syntax("invalid escape")),
        }
        Ok(())
    }

    fn hex4(&mut self) -> Result<u16, WireError> {
        let mut value = 0u16;
        for _ in 0..4 {
            let Some(byte) = self.bytes.get(self.index).copied() else {
                return Err(self.syntax("short unicode escape"));
            };
            let digit = match byte {
                b'0'..=b'9' => u16::from(byte - b'0'),
                b'a'..=b'f' => u16::from(byte - b'a') + 10,
                b'A'..=b'F' => u16::from(byte - b'A') + 10,
                _ => return Err(self.syntax("invalid unicode escape")),
            };
            value = (value << 4) | digit;
            self.index += 1;
        }
        Ok(value)
    }
}

fn check_limits_at(
    value: &Value,
    depth: usize,
    limits: &Limits,
    nodes: &mut usize,
    max_depth: &mut usize,
    max_collection: &mut usize,
) -> Result<(), WireError> {
    if depth > limits.max_depth {
        return Err(WireError::Limit {
            kind: "depth",
            max: limits.max_depth,
            actual: depth,
        });
    }
    *nodes += 1;
    if *nodes > limits.max_nodes {
        return Err(WireError::Limit {
            kind: "nodes",
            max: limits.max_nodes,
            actual: *nodes,
        });
    }
    if depth > *max_depth {
        *max_depth = depth;
    }
    match value {
        Value::Array(items) => {
            *max_collection = (*max_collection).max(items.len());
            for (index, item) in items.iter().enumerate() {
                if index >= limits.max_collection_entries {
                    return Err(WireError::Limit {
                        kind: "collection-entries",
                        max: limits.max_collection_entries,
                        actual: index + 1,
                    });
                }
                check_limits_at(item, depth + 1, limits, nodes, max_depth, max_collection)?;
            }
        }
        Value::Object(entries) => {
            *max_collection = (*max_collection).max(entries.len());
            for (index, (_, item)) in entries.iter().enumerate() {
                if index >= limits.max_collection_entries {
                    return Err(WireError::Limit {
                        kind: "collection-entries",
                        max: limits.max_collection_entries,
                        actual: index + 1,
                    });
                }
                check_limits_at(item, depth + 1, limits, nodes, max_depth, max_collection)?;
            }
        }
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => {}
    }
    Ok(())
}

fn shape_at(value: &Value, depth: usize, shape: &mut ValueShape) {
    shape.nodes += 1;
    shape.max_depth = shape.max_depth.max(depth);
    match value {
        Value::Array(items) => {
            shape.max_collection = shape.max_collection.max(items.len());
            for item in items {
                shape_at(item, depth + 1, shape);
            }
        }
        Value::Object(entries) => {
            shape.max_collection = shape.max_collection.max(entries.len());
            for (_, item) in entries {
                shape_at(item, depth + 1, shape);
            }
        }
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => {}
    }
}

fn write_value(output: &mut String, value: &Value, canonical: bool) {
    match value {
        Value::Null => output.push_str("null"),
        Value::Bool(true) => output.push_str("true"),
        Value::Bool(false) => output.push_str("false"),
        Value::Number(number) => write_number(output, *number),
        Value::String(text) => write_string(output, text),
        Value::Array(values) => {
            output.push('[');
            for (index, value) in values.iter().enumerate() {
                if index > 0 {
                    output.push(',');
                }
                write_value(output, value, canonical);
            }
            output.push(']');
        }
        Value::Object(entries) => write_object(output, entries, canonical),
    }
}

fn write_entries<'a>(
    output: &mut String,
    entries: impl Iterator<Item = &'a (Wtf16, Value)>,
    canonical: bool,
) {
    for (index, (key, value)) in entries.enumerate() {
        if index > 0 {
            output.push(',');
        }
        write_string(output, key);
        output.push(':');
        write_value(output, value, canonical);
    }
}

fn write_object(output: &mut String, entries: &[(Wtf16, Value)], canonical: bool) {
    if canonical {
        output.push('{');
        let mut ordered: Vec<&(Wtf16, Value)> = entries.iter().collect();
        ordered.sort_by(|left, right| left.0.cmp(&right.0));
        write_entries(output, ordered.into_iter(), canonical);
        output.push('}');
    } else {
        write_json_object_with(output, entries, |output, _, value| {
            write_value(output, value, false);
        });
    }
}

/// Writes one value in wire order into an existing buffer.
pub fn write_json_value(output: &mut String, value: &Value) {
    write_value(output, value, false);
}

/// Writes one string with the wire escaping into an existing buffer.
pub fn write_json_string(output: &mut String, text: &Wtf16) {
    write_string(output, text);
}

/// Writes object entries in wire order, letting the caller write each value.
///
/// The callback keeps large borrowed ledgers out of a cloned [`Value`] tree.
pub fn write_json_object_with(
    output: &mut String,
    entries: &[(Wtf16, Value)],
    mut write_field: impl FnMut(&mut String, &Wtf16, &Value),
) {
    output.push('{');
    let mut indices: Vec<(u32, &(Wtf16, Value))> = entries
        .iter()
        .filter_map(|entry| array_index(&entry.0).map(|index| (index, entry)))
        .collect();
    if indices.is_empty() {
        for (position, (key, value)) in entries.iter().enumerate() {
            if position > 0 {
                output.push(',');
            }
            write_string(output, key);
            output.push(':');
            write_field(output, key, value);
        }
    } else {
        indices.sort_by_key(|(index, _)| *index);
        for (position, (_, (key, value))) in indices.iter().enumerate() {
            if position > 0 {
                output.push(',');
            }
            write_string(output, key);
            output.push(':');
            write_field(output, key, value);
        }
        for (offset, (key, value)) in entries
            .iter()
            .filter(|entry| array_index(&entry.0).is_none())
            .enumerate()
        {
            if indices.len() + offset > 0 {
                output.push(',');
            }
            write_string(output, key);
            output.push(':');
            write_field(output, key, value);
        }
    }
    output.push('}');
}

fn write_value_legacy(output: &mut String, value: &Value) {
    match value {
        Value::Null => output.push_str("null"),
        Value::Bool(true) => output.push_str("true"),
        Value::Bool(false) => output.push_str("false"),
        Value::Number(number) => write_number(output, *number),
        Value::String(text) => write_string(output, text),
        Value::Array(values) => {
            output.push('[');
            for (index, value) in values.iter().enumerate() {
                if index > 0 {
                    output.push(',');
                }
                write_value_legacy(output, value);
            }
            output.push(']');
        }
        Value::Object(entries) => {
            let mut indices: Vec<(u32, &(Wtf16, Value))> = Vec::new();
            let mut strings: Vec<&(Wtf16, Value)> = Vec::new();
            for entry in entries {
                if entry.0.to_utf8().as_deref() == Ok("__proto__") {
                    continue;
                }
                if let Some(index) = array_index(&entry.0) {
                    indices.push((index, entry));
                } else {
                    strings.push(entry);
                }
            }
            indices.sort_by_key(|(index, _)| *index);
            strings.sort_by(|left, right| left.0.cmp(&right.0));
            output.push('{');
            for (position, (_, (key, value))) in indices.iter().enumerate() {
                if position > 0 {
                    output.push(',');
                }
                write_string(output, key);
                output.push(':');
                write_value_legacy(output, value);
            }
            for (position, (key, value)) in strings.iter().enumerate() {
                if position > 0 || !indices.is_empty() {
                    output.push(',');
                }
                write_string(output, key);
                output.push(':');
                write_value_legacy(output, value);
            }
            output.push('}');
        }
    }
}

/// ECMAScript array-index key: canonical decimal 0..=2^32-2.
fn array_index(key: &Wtf16) -> Option<u32> {
    let units = key.as_code_units();
    if units.is_empty() || (units.len() > 1 && units[0] == b'0' as u16) {
        return None;
    }
    let mut value: u64 = 0;
    for unit in units {
        if !(b'0' as u16..=b'9' as u16).contains(unit) {
            return None;
        }
        value = value
            .checked_mul(10)?
            .checked_add(u64::from(*unit - b'0' as u16))?;
    }
    (value <= 4_294_967_294).then_some(value as u32)
}

fn write_number(output: &mut String, number: f64) {
    if !number.is_finite() {
        output.push_str("null");
    } else if number == 0.0 {
        output.push('0');
    } else {
        let mut buffer = Buffer::new();
        output.push_str(buffer.format_finite(number));
    }
}

fn write_string(output: &mut String, text: &Wtf16) {
    output.push('"');
    let units = text.as_code_units();
    let mut index = 0;
    while index < units.len() {
        let unit = units[index];
        if (0xD800..=0xDBFF).contains(&unit) {
            if let Some(low) = units
                .get(index + 1)
                .copied()
                .filter(|low| (0xDC00..=0xDFFF).contains(low))
            {
                let scalar =
                    0x10000 + ((u32::from(unit) - 0xD800) << 10) + (u32::from(low) - 0xDC00);
                output.push(char::from_u32(scalar).expect("a surrogate pair is a scalar"));
                index += 2;
                continue;
            }
            write!(output, "\\u{unit:04x}").expect("writing to a String cannot fail");
        } else if (0xDC00..=0xDFFF).contains(&unit) {
            write!(output, "\\u{unit:04x}").expect("writing to a String cannot fail");
        } else {
            write_scalar(output, unit);
        }
        index += 1;
    }
    output.push('"');
}

fn write_scalar(output: &mut String, unit: u16) {
    match unit {
        0x08 => output.push_str("\\b"),
        0x09 => output.push_str("\\t"),
        0x0A => output.push_str("\\n"),
        0x0C => output.push_str("\\f"),
        0x0D => output.push_str("\\r"),
        0x22 => output.push_str("\\\""),
        0x5C => output.push_str("\\\\"),
        0x00..=0x1F => write!(output, "\\u{unit:04x}").expect("writing to a String cannot fail"),
        _ => output.push(char::from_u32(u32::from(unit)).expect("a non-surrogate BMP unit")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_structural_check_counts_the_same_nodes_and_depth_as_a_parse() {
        let value = Value::parse(r#"{"a":[1,true,null,"x"],"b":{"c":2}}"#).unwrap();
        let shape = value.check_limits(&Limits::default()).unwrap();
        assert_eq!(shape.nodes, 8);
        assert_eq!(shape.max_depth, 2);
    }

    #[test]
    fn the_structural_check_reports_the_same_limit_failures_as_a_parse() {
        let deep = |levels: usize| {
            let mut value = Value::Null;
            for _ in 0..levels {
                value = Value::Array(vec![value]);
            }
            value
        };
        let limits = Limits {
            max_nodes: 2,
            max_depth: 3,
            max_collection_entries: 1,
            ..Limits::default()
        };
        let cases = [
            deep(4),
            Value::Array(vec![Value::Number(1.0), Value::Number(2.0)]),
            Value::parse(r#"{"a":{"b":1}}"#).unwrap(),
        ];
        for value in cases {
            let text = value.to_wire();
            let parsed = Value::parse_with_limits(&text, &limits).unwrap_err();
            let checked = value.check_limits(&limits).unwrap_err();
            assert_eq!(format!("{parsed}"), format!("{checked}"), "{text}");
        }
    }

    #[test]
    fn parses_and_serializes_nested_values() {
        let value = Value::parse(r#"{"a":[1,true,null,"x"],"b":{"c":2}}"#).unwrap();
        assert_eq!(value.to_wire(), r#"{"a":[1,true,null,"x"],"b":{"c":2}}"#);
    }

    #[test]
    fn canonical_keys_sort_by_utf16_code_units() {
        let value = Value::parse(r#"{"b":1,"2":2,"1":3,"10":4,"a":0}"#).unwrap();
        assert_eq!(value.to_wire(), r#"{"1":3,"2":2,"10":4,"b":1,"a":0}"#);
        assert_eq!(value.to_canonical(), r#"{"1":3,"10":4,"2":2,"a":0,"b":1}"#);
    }

    #[test]
    fn number_formatting_matches_ecmascript() {
        let cases = [
            ("1.0", "1"),
            ("1e21", "1e+21"),
            ("1e-7", "1e-7"),
            ("-0", "0"),
            ("9007199254740993", "9007199254740992"),
            ("0.1", "0.1"),
            ("1e-6", "0.000001"),
            ("123456789012345678901", "123456789012345680000"),
        ];
        for (input, expected) in cases {
            assert_eq!(Value::parse(input).unwrap().to_wire(), expected, "{input}");
        }
    }

    #[test]
    fn lone_surrogates_are_escaped_and_pairs_are_utf8() {
        assert_eq!(
            Value::parse(r#""\ud800""#).unwrap().to_wire(),
            r#""\ud800""#
        );
        assert_eq!(
            Value::parse(r#""a\ud800b""#).unwrap().to_wire(),
            r#""a\ud800b""#
        );
        assert_eq!(
            Value::parse(r#""\ud83d\ude00""#).unwrap().to_wire(),
            "\"😀\""
        );
        assert_eq!(
            Value::parse(r#""\u0000""#).unwrap().to_wire(),
            r#""\u0000""#
        );
    }

    #[test]
    fn control_and_quote_escapes_match_json_stringify() {
        let value = Value::parse(r#""a\"b\\c\n\t\b\f\r/""#).unwrap();
        assert_eq!(value.to_wire(), r#""a\"b\\c\n\t\b\f\r/""#);
    }

    #[test]
    fn absent_keys_stay_absent_and_null_persists() {
        let value = Value::parse(r#"{"present":null,"value":1}"#).unwrap();
        assert_eq!(value.to_wire(), r#"{"present":null,"value":1}"#);
        assert!(!value.to_wire().contains("missing"));
    }

    #[test]
    fn duplicate_keys_and_non_finite_numbers_fail() {
        assert!(matches!(
            Value::parse(r#"{"a":1,"a":2}"#),
            Err(WireError::DuplicateKey { .. })
        ));
        assert!(matches!(
            Value::parse("1e400"),
            Err(WireError::NonFiniteNumber { .. })
        ));
        assert!(Value::parse("01").is_err());
        assert!(Value::parse("1.").is_err());
        assert!(Value::parse(r#"{"a":1} trailing"#).is_err());
    }

    #[test]
    fn empty_input_fails() {
        assert!(Value::parse("").is_err());
        assert!(Value::parse("   ").is_err());
    }

    #[test]
    fn rust_generated_objects_use_wire_enumeration() {
        let value = Value::Object(vec![
            (Wtf16::from_utf8("10"), Value::Number(1.0)),
            (Wtf16::from_utf8("b"), Value::Number(2.0)),
            (Wtf16::from_utf8("2"), Value::Number(3.0)),
            (Wtf16::from_utf8("1"), Value::Number(4.0)),
            (Wtf16::from_utf8("a"), Value::Number(5.0)),
        ]);
        assert_eq!(value.to_wire(), r#"{"1":4,"2":3,"10":1,"b":2,"a":5}"#);
    }

    #[test]
    fn legacy_canonical_orders_array_index_keys_numerically_first() {
        let value = Value::parse(r#"{"10":1,"2":2,"1":3,"b":4,"a":5}"#).unwrap();
        assert_eq!(
            value.to_legacy_canonical(),
            r#"{"1":3,"2":2,"10":1,"a":5,"b":4}"#
        );
        assert_eq!(value.to_canonical(), r#"{"1":3,"10":1,"2":2,"a":5,"b":4}"#);
    }

    #[test]
    fn legacy_canonical_handles_index_boundaries_nested_objects_and_surrogates() {
        let boundaries =
            Value::parse(r#"{"4294967295":1,"4294967294":2,"01":3,"0":4,"-1":5,"1.5":6}"#).unwrap();
        assert_eq!(
            boundaries.to_legacy_canonical(),
            r#"{"0":4,"4294967294":2,"-1":5,"01":3,"1.5":6,"4294967295":1}"#
        );
        let nested = Value::parse(r#"{"outer":{"10":1,"2":2},"list":[{"1":"a"}]}"#).unwrap();
        assert_eq!(
            nested.to_legacy_canonical(),
            r#"{"list":[{"1":"a"}],"outer":{"2":2,"10":1}}"#
        );
        let surrogate = Value::parse(r#"{"\ud800":1,"2":2,"1":3,"a":4}"#).unwrap();
        assert_eq!(
            surrogate.to_legacy_canonical(),
            r#"{"1":3,"2":2,"a":4,"\ud800":1}"#
        );
    }

    #[test]
    fn limits_reject_oversized_input_depth_collections_and_nodes() {
        let input = r#"{"a":[1,2,3]}"#;
        for limits in [
            Limits {
                max_input_bytes: 4,
                ..Limits::default()
            },
            Limits {
                max_depth: 1,
                ..Limits::default()
            },
            Limits {
                max_collection_entries: 2,
                ..Limits::default()
            },
            Limits {
                max_nodes: 2,
                ..Limits::default()
            },
        ] {
            assert!(matches!(
                Value::parse_with_limits(input, &limits),
                Err(WireError::Limit { .. })
            ));
        }
        assert!(Value::parse_with_limits(input, &Limits::default()).is_ok());
    }

    #[test]
    fn a_limit_failure_carries_its_machine_kind() {
        let error = Value::parse_with_limits(
            r#"{"a":[1]}"#,
            &Limits {
                max_depth: 1,
                ..Limits::default()
            },
        )
        .unwrap_err();
        let Value::Object(fields) = Value::parse(&error.to_failure_json()).unwrap() else {
            panic!("failure must be an object");
        };
        let field = |name: &str| {
            fields
                .iter()
                .find(|(key, _)| key.to_utf8().as_deref() == Ok(name))
                .map(|(_, value)| value)
                .expect("field exists")
        };
        assert_eq!(
            field("limitKind"),
            &Value::String(Wtf16::from_utf8("depth"))
        );
        assert_eq!(field("max"), &Value::Number(1.0));
    }

    #[test]
    fn malformed_inputs_are_structured_syntax_failures() {
        for input in ["{", "[1,", r#""\q""#, "tru", "1e", r#"{"a":}"#] {
            let error = Value::parse(input).unwrap_err();
            assert_eq!(error.kind(), "syntax", "{input}");
            assert!(
                error
                    .to_failure_json()
                    .starts_with(r#"{"code":"engine-contract-violation","#),
                "{input}"
            );
        }
    }

    #[test]
    fn a_contract_failure_is_machine_readable() {
        let error = Value::parse(r#"{"a":1,"a":2}"#).unwrap_err();
        let failure = Value::parse(&error.to_failure_json()).unwrap();
        let Value::Object(fields) = failure else {
            panic!("failure must be an object");
        };
        let field = |name: &str| {
            fields
                .iter()
                .find(|(key, _)| key.to_utf8().as_deref() == Ok(name))
                .map(|(_, value)| value)
                .expect("field exists")
        };
        assert_eq!(
            field("code"),
            &Value::String(Wtf16::from_utf8("engine-contract-violation"))
        );
        assert_eq!(
            field("kind"),
            &Value::String(Wtf16::from_utf8("duplicate-key"))
        );
    }
}
