import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Eye, ExternalLink, FileText, Loader2 } from "lucide-react";
import { openStoredFile, resolveFileUrl } from "@/lib/privateFiles";
import {
  extractDocumentText, fetchFileFromUrl, getFileExtension, isExtractableDocument, isHeicFile, isImageFile, normalizeImageFile,
} from "@/lib/fileExtraction";

type Preview =
  | { kind: "pdf"; url: string }
  | { kind: "image"; url: string }
  | { kind: "text"; text: string }
  | { kind: "none" };

const MAX_TEXT = 20000;

/** In-page preview of a stored private file: PDF/images inline, other documents as extracted text. */
export default function FilePreview({ stored, label = "קובץ מצורף" }: { stored: string; label?: string }) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const url = await resolveFileUrl(stored);
      const probe = new File([], decodeURIComponent(stored.split("/").pop()?.split("?")[0] || "file"));
      if (getFileExtension(probe) === "pdf") return setPreview({ kind: "pdf", url });
      if (isImageFile(probe)) {
        if (!isHeicFile(probe)) return setPreview({ kind: "image", url });
        const jpg = await normalizeImageFile(await fetchFileFromUrl(url));
        return setPreview({ kind: "image", url: URL.createObjectURL(jpg) });
      }
      if (isExtractableDocument(probe)) {
        const text = await extractDocumentText(await fetchFileFromUrl(url));
        return setPreview({ kind: "text", text: text.slice(0, MAX_TEXT) });
      }
      setPreview({ kind: "none" });
    } catch (e) {
      setError(e instanceof Error ? e.message : "לא ניתן להציג תצוגה מקדימה");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {!preview && (
          <Button variant="outline" size="sm" className="gap-1.5" onClick={load} disabled={loading}>
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Eye className="h-4 w-4" />} תצוגה מקדימה: {label}
          </Button>
        )}
        <Button variant="outline" size="sm" className="gap-1.5" onClick={() => openStoredFile(stored)}>
          <ExternalLink className="h-4 w-4" /> פתח בלשונית חדשה
        </Button>
      </div>
      {error && <p className="text-xs text-destructive">{error}. אפשר לפתוח את הקובץ בלשונית חדשה.</p>}
      {preview?.kind === "pdf" && <iframe src={preview.url} title={label} className="h-[32rem] w-full rounded border" />}
      {preview?.kind === "image" && <img src={preview.url} alt={label} className="max-h-[32rem] rounded border object-contain" />}
      {preview?.kind === "text" && (
        <pre dir="auto" className="max-h-96 overflow-auto rounded bg-muted p-2 text-xs whitespace-pre-wrap">{preview.text || "לא נמצא טקסט בקובץ"}</pre>
      )}
      {preview?.kind === "none" && (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><FileText className="h-4 w-4" /> אין תצוגה מקדימה לסוג הקובץ הזה, אפשר לפתוח אותו בלשונית חדשה.</p>
      )}
    </div>
  );
}
