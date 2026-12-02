import { useRef } from "react";

const W = 400;
const H = 150;

/** Draw a signature with the mouse, a finger or a pen. Calls onChange(dataUrl) or onChange(null) when cleared. */
export default function SignaturePad({ onChange }) {
  const canvas = useRef(null);
  const drawing = useRef(false);
  const inked = useRef(false);

  const point = (e) => {
    const r = canvas.current.getBoundingClientRect();
    return { x: ((e.clientX - r.left) * W) / r.width, y: ((e.clientY - r.top) * H) / r.height };
  };

  const down = (e) => {
    drawing.current = true;
    canvas.current.setPointerCapture?.(e.pointerId);
    const c = canvas.current.getContext("2d");
    const p = point(e);
    c.beginPath();
    c.moveTo(p.x, p.y);
  };

  const move = (e) => {
    if (!drawing.current) return;
    const c = canvas.current.getContext("2d");
    c.lineWidth = 2.5;
    c.lineCap = "round";
    c.strokeStyle = "#0f172a";
    const p = point(e);
    c.lineTo(p.x, p.y);
    c.stroke();
    inked.current = true;
  };

  const up = () => {
    if (!drawing.current) return;
    drawing.current = false;
    onChange(inked.current ? canvas.current.toDataURL("image/png") : null);
  };

  const clear = () => {
    canvas.current.getContext("2d").clearRect(0, 0, W, H);
    inked.current = false;
    onChange(null);
  };

  return (
    <div>
      <canvas
        ref={canvas}
        width={W}
        height={H}
        aria-label="Signature pad"
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerLeave={up}
        style={{ width: "100%", maxWidth: W, height: "auto", aspectRatio: `${W} / ${H}`, border: "1px dashed #94a3b8", borderRadius: 8, background: "#fff", touchAction: "none", cursor: "crosshair" }}
      />
      <div style={{ marginTop: 6 }}>
        <button type="button" className="btn-ghost btn-mini" onClick={clear}>Clear</button>
      </div>
    </div>
  );
}

// The server accepts a signature up to 200 KB, but Express reads JSON bodies up to 100 KB unless app.ts raises the limit.
// Keeping the picture small means it uploads fast and works either way.
const MAX_DATA_URL = 90000;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const READ_TIMEOUT_MS = 15000;

/** Size that fits maxW x (maxW * H / W) without enlarging. */
export function fitSize(w, h, maxW) {
  const scale = Math.min(maxW / w, (maxW * (H / W)) / h, 1);
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

/**
 * Turns a signature on light paper into ink on a transparent background (changes `data`, RGBA, in place).
 * "Paper" is whatever brightness most of the picture has, so a shaded or greyish photo works too.
 * A picture that already has transparency is left alone.
 * Returns the share of pixels that carry ink (0..1), or null when the picture was left alone.
 * A picture whose paper is dark counts as all ink (1): it is not a signature on light paper.
 */
export function toInk(data) {
  const px = data.length / 4;
  for (let i = 3; i < data.length; i += 4) if (data[i] < 250) return null;

  const lums = new Float32Array(px);
  const hist = new Uint32Array(256);
  for (let i = 0, n = 0; i < data.length; i += 4, n += 1) {
    const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    lums[n] = lum;
    hist[Math.min(255, Math.round(lum))] += 1;
  }
  let acc = 0;
  let paper = 255;
  for (let v = 0; v < 256; v += 1) {
    acc += hist[v];
    if (acc >= px * 0.9) { paper = v; break; }
  }
  if (paper < 110) return 1;

  let inked = 0;
  for (let i = 0, n = 0; i < data.length; i += 4, n += 1) {
    const t = lums[n] / paper;
    const raw = Math.max(0, Math.min(1, (0.85 - t) / 0.2)) * 255;
    const a = Math.min(255, Math.round(raw / 16) * 16); // few alpha levels compress far better than noise
    data[i + 3] = a;
    if (a === 0) {
      data[i] = data[i + 1] = data[i + 2] = 0;
    } else {
      data[i] = (data[i] >> 5) << 5; // coarser colour keeps the hue and drops the grain
      data[i + 1] = (data[i + 1] >> 5) << 5;
      data[i + 2] = (data[i + 2] >> 5) << 5;
      if (a > 40) inked += 1;
    }
  }
  return inked / px;
}

const withTimeout = (promise, ms, message) =>
  new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); }
    );
  });

// Decode without freezing the page: the browser does it off the main thread and shrinks big camera photos while decoding.
async function decode(file) {
  if (typeof createImageBitmap === "function") {
    try {
      return await createImageBitmap(file, { resizeWidth: 800, resizeQuality: "high" });
    } catch {
      try {
        return await createImageBitmap(file);
      } catch {
        /* fall through to <img> */
      }
    }
  }
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("The picture could not be read.")); };
    img.src = url;
  });
}

/**
 * A picture of a signature (PNG or JPG) becomes a small PNG with a transparent background,
 * so it prints cleanly on the form and uploads quickly.
 */
export async function fileToPng(file) {
  if (!file || !["image/png", "image/jpeg"].includes(file.type)) throw new Error("Choose a PNG or JPG picture.");
  if (file.size > MAX_FILE_BYTES) throw new Error("The picture is larger than 10 MB. Use a smaller one.");

  const bmp = await withTimeout(decode(file), READ_TIMEOUT_MS, "The picture took too long to read. Try a smaller one.");
  try {
    for (const maxW of [W, 300, 220, 150]) {
      const { width, height } = fitSize(bmp.width, bmp.height, maxW);
      const c = document.createElement("canvas");
      c.width = width;
      c.height = height;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(bmp, 0, 0, width, height);
      const img = ctx.getImageData(0, 0, width, height);
      const ink = toInk(img.data);
      if (ink !== null) {
        if (ink < 0.002) throw new Error("No signature was found in the picture. Use dark ink on white paper.");
        if (ink > 0.6) throw new Error("This does not look like a signature on light paper. Use dark ink on white paper.");
        ctx.putImageData(img, 0, 0);
      }
      const out = c.toDataURL("image/png");
      if (out.length <= MAX_DATA_URL) return out;
    }
    throw new Error("The picture is too detailed. Use a clearer photo of just the signature.");
  } finally {
    bmp.close?.();
  }
}
