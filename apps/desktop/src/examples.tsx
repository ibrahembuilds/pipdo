import { IconFile, IconList, IconX } from './icons.tsx';

/** A file you attached to a task to show what you want. */
export interface Attached {
  id: string;
  name: string;
  kind: 'image' | 'text';
  /** Pictures: a PNG or JPEG data URL. Text: the text. */
  data: string;
}

export const EXAMPLES_MAX = 6;
const TEXT_MAX = 20_000;
const PICTURE_EDGE = 1600;
const PICTURE_BYTES = 2_800_000;
const TEXT_FILE = /\.(txt|md|csv|tsv|json|html?|xml|log|eml|ini|yaml|yml)$/i;

function asDataUrl(f: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error('Could not read the file.'));
    r.readAsDataURL(f);
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('That picture could not be opened.'));
    img.src = src;
  });
}

/** Pictures are kept as they are when small; otherwise scaled to 1600 px on the long edge. */
async function readPicture(f: File, name: string): Promise<Attached> {
  const original = await asDataUrl(f);
  const img = await loadImage(original);
  const scale = Math.min(1, PICTURE_EDGE / Math.max(img.naturalWidth, img.naturalHeight));
  const plain = f.type === 'image/png' || f.type === 'image/jpeg';
  let data = original;
  if (!plain || scale < 1 || f.size > PICTURE_BYTES) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * scale));
    c.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const g = c.getContext('2d');
    if (!g) throw new Error('That picture could not be opened.');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(img, 0, 0, c.width, c.height);
    data = c.toDataURL('image/png');
    if (data.length * 0.75 > PICTURE_BYTES) data = c.toDataURL('image/jpeg', 0.85);
  }
  if (data.length * 0.75 > PICTURE_BYTES) throw new Error(`${name} is too large, even made smaller.`);
  return { id: crypto.randomUUID(), name, kind: 'image', data };
}

export async function readExample(f: File): Promise<Attached> {
  const name = f.name || (f.type.startsWith('image/') ? 'pasted picture.png' : 'example.txt');
  if (f.type.startsWith('image/')) return readPicture(f, name);
  if (f.type.startsWith('text/') || f.type === 'application/json' || TEXT_FILE.test(name)) {
    if (f.size > 400_000) throw new Error(`${name} is too long. Attach a part of it, up to 20,000 characters.`);
    const text = await f.text();
    if (!text.trim()) throw new Error(`${name} is empty.`);
    if (text.length > TEXT_MAX) throw new Error(`${name} is longer than 20,000 characters. Attach a shorter part.`);
    return { id: crypto.randomUUID(), name, kind: 'text', data: text };
  }
  throw new Error(`${name}: attach pictures or text files.`);
}

export function ExampleChips({ list, onRemove, onList }: { list: Attached[]; onRemove?: (id: string) => void; onList?: (e: Attached) => void }) {
  if (!list.length) return null;
  return (
    <ul className="examples" aria-label="Examples for this task">
      {list.map((e) => (
        <li key={e.id} className="example">
          {e.kind === 'image' ? <img src={e.data} alt="" className="example-thumb" /> : <IconFile className="example-icon" />}
          <span className="example-name" title={e.kind === 'text' ? e.data.slice(0, 300) : e.name}>
            {e.name}
          </span>
          {onList && e.kind === 'text' ? (
            <button type="button" className="example-x" aria-label={`Do each task in ${e.name}, one by one`} title="Not an example? Do each line or row as its own task." onClick={() => onList(e)}>
              <IconList />
            </button>
          ) : null}
          {onRemove ? (
            <button type="button" className="example-x" aria-label={`Remove ${e.name}`} onClick={() => onRemove(e.id)}>
              <IconX />
            </button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
