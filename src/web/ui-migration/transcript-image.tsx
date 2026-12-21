// A cold open of a conversation whose pictures have stored sizes (transcript-image.browser.mjs): the real Transcript,
// with every attachment read held until the probe calls `releaseImages()`, so it can measure each row in the frame the
// placeholders are drawn in and again once the pictures have loaded.
import '../src/components/ui/root.css';
import '../src/components/ui/reset.css';
import '../src/index.css';
import '../src/components/ui/foundation.css';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { AttachmentResolverContext, Transcript, type RunEvent } from '../src/components/Transcript';

/** Each picture's size in pixels; `unknown` is drawn too, but no event states its size. */
const PICTURES: Record<string, [number, number]> = {
  sent: [800, 600],
  wide: [1600, 900],
  tall: [900, 1600],
  small: [300, 200],
  unknown: [640, 960],
};
const size = (id: string) => ({ width: PICTURES[id][0], height: PICTURES[id][1] });

function pictureUrl(id: string): Promise<string> {
  const [width, height] = PICTURES[id];
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d')!;
  context.fillStyle = '#4b7bec';
  context.fillRect(0, 0, width, height);
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(URL.createObjectURL(blob!)), 'image/png'));
}

let release!: () => void;
const released = new Promise<void>((resolve) => {
  release = resolve;
});
(window as unknown as { releaseImages: () => void }).releaseImages = () => release();
const resolveImage = async (id: string) => {
  await released;
  return pictureUrl(id);
};

const ts = '2026-12-21T09:00:00.000Z';
const events = [
  { seq: 1, type: 'user', ts, payload: { text: 'This is the screen.', attachments: [{ id: 'sent', mime: 'image/png', ...size('sent') }] } },
  {
    seq: 2, type: 'assistant', ts,
    payload: {
      text: 'The wide one:\n\n![wide](orbit-attachment:wide)\n\nThe tall one:\n\n![tall](orbit-attachment:tall)\n\n'
        + 'And a small one: ![small](orbit-attachment:small)',
      imageSizes: { wide: size('wide'), tall: size('tall'), small: size('small') },
    },
  },
  { seq: 3, type: 'assistant', ts, payload: { text: 'One from before sizes were kept:\n\n![unknown](orbit-attachment:unknown)' } },
] as unknown as RunEvent[];

createRoot(document.getElementById('root')!).render(
  <MemoryRouter>
    <AttachmentResolverContext.Provider value={resolveImage}>
      <div style={{ maxWidth: 820, margin: '0 auto', padding: 16 }}>
        <Transcript events={events} />
      </div>
    </AttachmentResolverContext.Provider>
  </MemoryRouter>,
);
