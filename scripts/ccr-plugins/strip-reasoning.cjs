// Fixes for NVIDIA NIM behind claude-code-router 1.0.73.
// 1. NVIDIA rejects ccr's `reasoning` object ("Unsupported parameter(s): reasoning").
//    It takes `reasoning_effort` instead, so map one to the other.
// 2. ccr JSON.stringifies a tool_result whose content is an array, so an image
//    returned by a tool (Claude Code's Read on a PNG) reaches the model as
//    base64 text and it guesses. Move those images into a user message placed
//    after the tool messages, where the OpenAI format allows images.

function toImageUrl(part) {
  const s = part.source || {};
  const url = s.type === "base64" ? `data:${s.media_type};base64,${s.data}` : s.url;
  return url ? { type: "image_url", image_url: { url } } : null;
}

// Returns the images found in one tool message and rewrites its content to text only.
function extractImages(msg) {
  if (typeof msg.content !== "string" || !msg.content.startsWith("[")) return [];
  let parts;
  try {
    parts = JSON.parse(msg.content);
  } catch {
    return [];
  }
  if (!Array.isArray(parts) || !parts.some((p) => p && p.type === "image")) return [];
  const images = parts.filter((p) => p && p.type === "image").map(toImageUrl).filter(Boolean);
  const text = parts.filter((p) => p && p.type === "text").map((p) => p.text).join("\n");
  msg.content = text || "[image returned by the tool; see the next user message]";
  return images;
}

function moveToolImages(messages) {
  const out = [];
  let pending = [];
  for (const msg of messages) {
    if (msg.role === "tool") {
      pending.push(...extractImages(msg));
      out.push(msg);
      continue;
    }
    if (pending.length) {
      if (msg.role === "user") {
        const rest = typeof msg.content === "string" ? [{ type: "text", text: msg.content }] : msg.content || [];
        out.push({ ...msg, content: [...pending, ...rest] });
        pending = [];
        continue;
      }
      out.push({ role: "user", content: pending });
      pending = [];
    }
    out.push(msg);
  }
  if (pending.length) out.push({ role: "user", content: pending });
  return out;
}

class StripReasoning {
  name = "strip-reasoning";
  async transformRequestIn(req) {
    if (req.reasoning) {
      delete req.reasoning;
      req.reasoning_effort = "high";
    }
    if (Array.isArray(req.messages)) req.messages = moveToolImages(req.messages);
    return req;
  }
}
module.exports = StripReasoning;
module.exports.moveToolImages = moveToolImages;

// Self-check: node strip-reasoning.cjs
if (require.main === module) {
  const assert = require("node:assert");
  const img = { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } };
  const r = moveToolImages([
    { role: "assistant", content: "", tool_calls: [{ id: "1" }, { id: "2" }] },
    { role: "tool", tool_call_id: "1", content: JSON.stringify([img]) },
    { role: "tool", tool_call_id: "2", content: "plain text" },
    { role: "user", content: [{ type: "text", text: "hi" }] },
  ]);
  assert.equal(r.length, 4);
  assert.ok(!r[1].content.includes("AAAA"));
  assert.equal(r[2].content, "plain text");
  assert.equal(r[3].content[0].image_url.url, "data:image/png;base64,AAAA");
  assert.equal(r[3].content[1].text, "hi");
  const tail = moveToolImages([{ role: "tool", tool_call_id: "1", content: JSON.stringify([img]) }]);
  assert.equal(tail[1].role, "user");
  console.log("ok");
}
