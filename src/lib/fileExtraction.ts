import * as pdfjsLib from "pdfjs-dist";
// Vite-bundled worker asset (avoids the classic Tesseract-style bug of guessing
// a CDN worker/version path at runtime).
import pdfjsWorker from "pdfjs-dist/build/pdf.worker.min.mjs?url";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker;

export const DOCUMENT_EXTENSIONS = [
  "pdf", "doc", "docx", "xls", "xlsx", "xlsm", "ods", "csv", "tsv", "ppt", "pptx", "odt", "odp",
  "rtf", "html", "htm", "json", "txt", "md",
];
export const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "gif", "bmp", "heic", "heif"];

/** Old binary Office formats (OLE2) that no browser-side library reads reliably. */
const LEGACY_BINARY = ["doc", "ppt"];

export function isHeicFile(file: File): boolean {
  return /hei[cf]/i.test(file.type) || ["heic", "heif"].includes(getFileExtension(file));
}

/**
 * iPhone photos are HEIC, which most browsers (and the OCR service) can't read.
 * Converts them to JPEG and passes every other file through untouched.
 */
export async function normalizeImageFile(file: File): Promise<File> {
  if (!isHeicFile(file)) return file;
  try {
    const heic2any = (await import("heic2any")).default;
    const out = await heic2any({ blob: file, toType: "image/jpeg", quality: 0.9 });
    const blob = Array.isArray(out) ? out[0] : out;
    return new File([blob], file.name.replace(/\.hei[cf]$/i, "") + ".jpg", { type: "image/jpeg" });
  } catch {
    throw new Error("לא ניתן להמיר את תמונת ה-HEIC. נסו לשמור אותה כ-JPG ולהעלות שוב.");
  }
}

export function getFileExtension(file: File): string {
  return (file.name.split(".").pop() || "").toLowerCase();
}

/** Fetches a publicly-hosted file (e.g. a Supabase Storage URL) as a File, so it
 * can be run through the same extraction/OCR helpers used for local uploads. */
export async function fetchFileFromUrl(url: string): Promise<File> {
  const res = await fetch(url);
  if (!res.ok) throw new Error("לא ניתן היה להוריד את הקובץ");
  const blob = await res.blob();
  const name = decodeURIComponent(url.split("/").pop()?.split("?")[0] || "file");
  return new File([blob], name, { type: blob.type });
}

export function isImageFile(file: File): boolean {
  return file.type.startsWith("image/") || IMAGE_EXTENSIONS.includes(getFileExtension(file));
}

export function isExtractableDocument(file: File): boolean {
  return DOCUMENT_EXTENSIONS.includes(getFileExtension(file));
}

async function extractPdf(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
  const pages: string[] = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    const strs = content.items.map((i: any) => i.str);
    pages.push(`--- עמוד ${p} ---\n${strs.join(" ")}`);
  }
  return pages.join("\n\n");
}

async function extractDocx(file: File): Promise<string> {
  const mammoth = await import("mammoth");
  const buf = await file.arrayBuffer();
  const result = await mammoth.extractRawText({ arrayBuffer: buf });
  return result.value;
}

async function extractSpreadsheet(file: File): Promise<string> {
  const XLSX = await import("xlsx");
  const buf = await file.arrayBuffer();
  const wb = XLSX.read(buf, { type: "array" });
  return wb.SheetNames.map((name) => {
    const sheet = wb.Sheets[name];
    const csv = XLSX.utils.sheet_to_csv(sheet);
    return `--- גיליון: ${name} ---\n${csv.trim()}`;
  }).join("\n\n");
}

async function extractPptx(file: File): Promise<string> {
  const JSZip = (await import("jszip")).default;
  const buf = await file.arrayBuffer();
  const zip = await JSZip.loadAsync(buf);
  const slideFiles = Object.keys(zip.files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((a, b) => {
      const na = parseInt(a.match(/slide(\d+)\.xml/)![1], 10);
      const nb = parseInt(b.match(/slide(\d+)\.xml/)![1], 10);
      return na - nb;
    });

  const slides: string[] = [];
  for (const name of slideFiles) {
    const xml = await zip.files[name].async("text");
    const matches = [...xml.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]);
    const num = name.match(/slide(\d+)\.xml/)![1];
    slides.push(`--- שקופית ${num} ---\n${matches.join(" ")}`);
  }
  return slides.join("\n\n");
}

async function extractOpenDocument(file: File, entry: string): Promise<string> {
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const xml = await zip.file(entry)?.async("text");
  if (!xml) throw new Error("הקובץ פגום או ריק");
  const doc = new DOMParser().parseFromString(
    xml.replace(/<text:(p|h)\b/g, "\n<text:$1").replace(/<text:line-break\/>/g, "\n"),
    "application/xml",
  );
  return (doc.documentElement.textContent || "").replace(/\n{3,}/g, "\n\n").trim();
}

function extractRtf(raw: string): string {
  return raw
    .replace(/\\'([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\u(-?\d+)\??/g, (_, n) => String.fromCharCode(n < 0 ? n + 65536 : +n))
    .replace(/\\par[d]?/g, "\n")
    .replace(/\{\\\*[^{}]*\}/g, "")
    .replace(/\\[a-z]+-?\d* ?/gi, "")
    .replace(/[{}]/g, "")
    .trim();
}

function extractHtml(raw: string): string {
  const doc = new DOMParser().parseFromString(raw, "text/html");
  doc.querySelectorAll("script,style").forEach((n) => n.remove());
  return (doc.body.textContent || "").replace(/\s*\n\s*/g, "\n").trim();
}

/**
 * Extracts text from a document file entirely client-side (PDF/Word/Excel/PowerPoint/plain
 * text) — no upload required. Throws for unsupported extensions; use isImageFile +
 * requestImageOcr (fileOcr.ts) for photos/scans instead.
 */
export async function extractDocumentText(file: File): Promise<string> {
  const ext = getFileExtension(file);
  if (LEGACY_BINARY.includes(ext)) {
    throw new Error(`קבצי .${ext} ישנים אינם נתמכים. פתחו בוורד/פאוורפוינט ושמרו כ-${ext}x.`);
  }
  if (ext === "pdf") return extractPdf(file);
  if (ext === "docx") return extractDocx(file);
  if (["xlsx", "xlsm", "xls", "ods", "csv", "tsv"].includes(ext)) return extractSpreadsheet(file);
  if (ext === "pptx") return extractPptx(file);
  if (ext === "odt") return extractOpenDocument(file, "content.xml");
  if (ext === "odp") return extractOpenDocument(file, "content.xml");
  if (ext === "rtf") return extractRtf(await file.text());
  if (ext === "html" || ext === "htm") return extractHtml(await file.text());
  if (["txt", "md", "json"].includes(ext)) return file.text();
  throw new Error(`סוג קובץ לא נתמך לחילוץ טקסט: .${ext}`);
}
