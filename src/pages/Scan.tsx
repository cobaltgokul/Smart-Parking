import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { Loading, Notice } from "@/components/ui";
import type { FoundBay } from "@/lib/detect";
import { messageOf, useLoad } from "@/lib/hooks";
import { openPhoto, scanPhoto } from "@/lib/photo";
import { useSession } from "@/lib/session";

interface Photo {
  canvas: HTMLCanvasElement;
  url: string;
}

const show = (canvas: HTMLCanvasElement): Photo => ({ canvas, url: canvas.toDataURL("image/jpeg", 0.88) });

/** One bay drawn on the photo. Works like a button. */
function Box({ bay, number, photo, onFlip }: { bay: FoundBay; number: number; photo: HTMLCanvasElement; onFlip: () => void }) {
  const corners = bay.corners.map(([x, y]) => [(x * photo.width) / 100, (y * photo.height) / 100]);
  const middle = (axis: 0 | 1) => corners.reduce((sum, c) => sum + c[axis], 0) / 4;
  const side = (a: number, b: number) => Math.hypot(corners[a][0] - corners[b][0], corners[a][1] - corners[b][1]);
  return (
    <g
      role="button"
      tabIndex={0}
      className={`box ${bay.taken ? "" : "is-free"}`}
      aria-label={`Bay ${number}, ${bay.taken ? "taken" : "free"}. Change`}
      onClick={onFlip}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        onFlip();
      }}
    >
      <polygon points={corners.map((c) => c.join()).join(" ")} />
      <text x={middle(0)} y={middle(1)} fontSize={Math.min(side(0, 1), side(1, 2)) * 0.42}>{number}</text>
    </g>
  );
}

export default function Scan() {
  const { locationId, areaId } = useParams();
  const { api } = useSession();
  const navigate = useNavigate();
  const [photo, setPhoto] = useState<Photo | null>(null);
  const [bays, setBays] = useState<FoundBay[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { data, error: loadError } = useLoad(() => api.locations(), [api]);

  const location = data?.find((l) => l.id === locationId);
  const area = location?.areas.find((a) => a.id === areaId);
  if (!data) return loadError ? <Notice title="This page didn't load">{loadError}</Notice> : <Loading />;
  if (!location || !area) {
    return <Notice title="We can't find that parking area" action={<Link className="btn" to="/dashboard">See all locations</Link>} />;
  }

  const map = `/location/${location.id}?area=${area.id}`;

  const work = async (task: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (e) {
      setError(messageOf(e));
    }
    setBusy(false);
  };

  const choose = (file?: File) => {
    if (!file || busy) return;
    setBays(null);
    setPhoto(null);
    void work(async () => setPhoto(show(await openPhoto(file))));
  };

  const find = () => work(async () => {
    const found = await scanPhoto(photo!.canvas);
    if (!found.length) {
      throw new Error("No clear bays found. Use a photo taken straight from above, not from the side, with the white lines visible.");
    }
    setBays(found);
  });

  const save = () => work(async () => {
    await api.saveScan(area.id, bays!.map((b) => b.taken));
    toast.success(`${area.name} now shows ${bays!.length} bays`);
    navigate(map);
  });

  const flip = (index: number) =>
    setBays((all) => all!.map((b, i) => (i === index ? { ...b, taken: !b.taken } : b)));

  const free = bays?.filter((b) => !b.taken).length ?? 0;

  return (
    <>
      <Link className="back" to={map}>Back to the map</Link>
      <div className="page-head">
        <div>
          <h1>Update {area.name} from a photo</h1>
          <p>Use a picture taken straight from above, with the painted lines visible. For a video, the first frame is used.</p>
        </div>
      </div>
      <div className="scan">
        {bays && photo ? (
          <div className="scan-frame">
            <img src={photo.url} alt="Scanned parking area" />
            <svg viewBox={`0 0 ${photo.canvas.width} ${photo.canvas.height}`}>
              {bays.map((b, i) => (
                <Box key={i} bay={b} number={i + 1} photo={photo.canvas} onFlip={() => flip(i)} />
              ))}
            </svg>
          </div>
        ) : (
          <label
            className={`scan-photo ${photo ? "has-photo" : ""}`}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => { e.preventDefault(); choose(e.dataTransfer.files[0]); }}
          >
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime"
              disabled={busy}
              onChange={(e) => { choose(e.target.files?.[0]); e.target.value = ""; }}
            />
            {photo ? (
              <span className="scan-frame">
                <img src={photo.url} alt="Parking area to scan" />
                {busy && <span className="scan-line" />}
              </span>
            ) : (
              <span className="scan-ask"><b>Choose a photo or video</b>or drop it here</span>
            )}
          </label>
        )}

        <div className="panel">
          {bays ? (
            <>
              <div className="panel-bay"><span>{bays.length} bays found</span><b>{free} free, {bays.length - free} taken</b></div>
              <p className="panel-note">Something wrong? Tap a bay on the photo to switch it between free and taken.</p>
              <button className="btn btn-primary" disabled={busy} onClick={save}>{busy ? "Saving…" : "Update the map"}</button>
              <button className="btn" disabled={busy} onClick={() => { setPhoto(null); setBays(null); setError(""); }}>Use another photo</button>
              <p className="panel-note">This replaces the bays in {area.name}. Booked bays stay booked.</p>
            </>
          ) : (
            <>
              <div className="panel-bay"><span>{location.name}</span><b>{area.name}</b></div>
              <p className="panel-note">The scan runs on this device, so your photo is never uploaded. You check the result before the map changes.</p>
              <button className="btn btn-primary" disabled={!photo || busy} onClick={find}>
                {busy && photo ? "Looking for bays…" : "Find free bays"}
              </button>
            </>
          )}
          {error && <p className="error" role="alert">{error}</p>}
        </div>
      </div>
    </>
  );
}
