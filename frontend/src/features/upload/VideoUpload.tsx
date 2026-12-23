import { useRef, useState } from "react";
import { Film, LockKeyhole, Upload } from "lucide-react";
import type { ProcessingMode } from "../../domain/analysisTypes";
import { IS_GITHUB_PAGES } from "../../runtime";

interface VideoUploadProps {
  error: string | null;
  onFiles: (files: File[]) => void;
  processingMode: ProcessingMode;
  onProcessingModeChange: (mode: ProcessingMode) => void;
}

const VIDEO_TYPES = [
  ".mp4", ".mov", ".m4v", ".avi", ".mkv", ".webm", ".wmv", ".flv",
  ".mpeg", ".mpg", ".3gp", ".m2ts", ".mts", ".ts", ".ogv", ".asf",
];

export function VideoUpload({ error, onFiles, processingMode, onProcessingModeChange }: VideoUploadProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  function accept(files: FileList | File[] | undefined) {
    if (files?.length) onFiles(Array.from(files));
  }

  return (
    <main className="video-upload">
      <section className="upload-intro">
        <h1>See the shot · Fix the form</h1>
        <p>Track the ball, score shots and review form</p>
      </section>
      <label className="analysis-depth-control">
        <span>Analysis depth</span>
        <select
          aria-label="Analysis depth"
          value={processingMode}
          onChange={(event) => onProcessingModeChange(event.currentTarget.value as ProcessingMode)}
        >
          <option value="normal">Normal · faster overview</option>
          <option value="deep">Deep · finer pose and ball tracking</option>
        </select>
      </label>
      <button
        className={`upload-drop ${dragging ? "is-dragging" : ""}`}
        type="button"
        onClick={() => inputRef.current?.click()}
        onDragEnter={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragOver={(event) => event.preventDefault()}
        onDragLeave={(event) => {
          // Moving onto the icon or label inside the box also counts as leaving it.
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          accept(event.dataTransfer.files);
        }}
      >
        <input
          ref={inputRef}
          type="file"
          multiple
          accept={VIDEO_TYPES.join(",")}
          onChange={(event) => {
            accept(event.target.files ?? undefined);
            event.currentTarget.value = "";
          }}
          tabIndex={-1}
        />
        <span className="upload-icon"><Upload aria-hidden="true" size={24} /></span>
        <strong>Choose basketball videos</strong>
        <span>Drop clips · {IS_GITHUB_PAGES ? "Browser-playable video" : "MP4, MOV, WebM and more"}</span>
      </button>
      {error ? <p className="error-message" role="alert">{error}</p> : null}
      <div className="privacy-row">
        <span><LockKeyhole aria-hidden="true" size={16} />No cloud upload</span>
        <span><Film aria-hidden="true" size={16} />{IS_GITHUB_PAGES ? "H.264 MP4 recommended" : "Rotation and codec normalized automatically"}</span>
      </div>
      <p className="local-note">Single-camera estimates · review uncertain calls</p>
    </main>
  );
}
