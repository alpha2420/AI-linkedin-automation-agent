import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ uploadImage: vi.fn(), readImage: vi.fn() }));
const render_ = vi.hoisted(() => ({ renderSlide: vi.fn() }));
vi.mock('./platformsApi', () => ({ platformsApi: api }));
vi.mock('./slides', async (original) => ({ ...(await original<typeof import('./slides')>()), renderSlide: render_.renderSlide, blobToBase64: async () => 'QQ==' }));

import { edgeColour, frameSize, moveItem, placement, suggestedFit } from './slides';
import { useSlides } from './useSlides';
import { SlideStrip } from './SlideStrip';
import { PhotoGrid, SwipeSlides } from './FeedMedia';

describe('fitting a picture to the feed', () => {
  it('gives one size for every feed, or keeps the shape within what Instagram accepts', () => {
    expect(frameSize(4000, 3000, 'portrait')).toEqual([1080, 1350]);
    expect(frameSize(500, 500, 'square')).toEqual([1080, 1080]);
    expect(frameSize(1200, 628, 'original')).toEqual([1200, 628]);
    for (const [w, h] of [[1080, 1920], [4000, 500], [6000, 4000], [100, 100]]) {
      const [fw, fh] = frameSize(w, h, 'original');
      expect(fw / fh).toBeGreaterThanOrEqual(0.799);
      expect(fw / fh).toBeLessThanOrEqual(1.915);
      expect(fw).toBeLessThanOrEqual(1440);
      expect(fw).toBeGreaterThanOrEqual(320);
    }
  });

  it('crops only when little is lost, otherwise shows the whole picture', () => {
    expect(suggestedFit(1080, 1350, 'portrait')).toBe('fill');
    expect(suggestedFit(1500, 2000, 'portrait')).toBe('fill'); // 3:4 phone photo
    expect(suggestedFit(1200, 628, 'portrait')).toBe('fit'); // banner with text
    expect(placement(1200, 600, 1080, 1350, 'fit')).toEqual({ x: 0, y: 405, w: 1080, h: 540 });
    expect(placement(1000, 1000, 1080, 1350, 'fill')).toEqual({ x: -135, y: 0, w: 1350, h: 1350 });
  });

  it('uses the edge colour of a flat design as background, and none for a photo', () => {
    const flat = new Uint8ClampedArray(4 * 4 * 4).fill(40);
    expect(edgeColour(flat, 4, 4)).toBe('rgb(40, 40, 40)');
    flat[0] = 200;
    expect(edgeColour(flat, 4, 4)).toBeNull();
  });

  it('reorders without losing or repeating a picture', () => {
    expect(moveItem(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a']);
    expect(moveItem(['a', 'b'], 0, 5)).toEqual(['a', 'b']);
  });
});

const file = (name: string, type = 'image/png') => new File(['x'], name, { type });

beforeEach(() => {
  let n = 0;
  URL.createObjectURL = vi.fn(() => `blob:${++n}`);
  URL.revokeObjectURL = vi.fn();
  let up = 0;
  api.uploadImage.mockReset().mockImplementation(async () => ({ imageUrl: `/uploads/u/${++up}.jpg` }));
  api.readImage.mockReset().mockResolvedValue(new Blob(['x']));
  render_.renderSlide.mockReset().mockImplementation(async (source: Blob, shape: string, fit: string | null) => ({ blob: source, width: shape === 'square' ? 1080 : 1080, height: shape === 'square' ? 1080 : 1350, fit: fit ?? 'fill' }));
});

describe('useSlides', () => {
  it('prepares and uploads up to ten pictures', async () => {
    const { result } = renderHook(() => useSlides());
    act(() => result.current.add(Array.from({ length: 12 }, (_, i) => file(`${i}.png`))));
    expect(result.current.busy).toBe(true);
    await waitFor(() => expect(result.current.busy).toBe(false));
    expect(result.current.urls).toHaveLength(10);
    expect(new Set(result.current.urls).size).toBe(10);
  });

  it('a slower, older result never replaces a newer one', async () => {
    const { result } = renderHook(() => useSlides());
    let finishOld!: (v: { imageUrl: string }) => void;
    api.uploadImage.mockImplementationOnce(() => new Promise((r) => { finishOld = r; })).mockResolvedValueOnce({ imageUrl: '/uploads/u/square.jpg' });
    act(() => result.current.add([file('a.png')]));
    await waitFor(() => expect(api.uploadImage).toHaveBeenCalledTimes(1));
    act(() => result.current.setShape('square'));
    await waitFor(() => expect(result.current.urls).toEqual(['/uploads/u/square.jpg']));
    await act(async () => finishOld({ imageUrl: '/uploads/u/portrait.jpg' }));
    expect(result.current.urls).toEqual(['/uploads/u/square.jpg']);
  });

  it('reports a failed picture and can try it again', async () => {
    const { result } = renderHook(() => useSlides());
    api.uploadImage.mockRejectedValueOnce(new Error('No connection'));
    act(() => result.current.add([file('a.png')]));
    await waitFor(() => expect(result.current.failed).toBe(true));
    act(() => result.current.retry(result.current.slides[0].id));
    await waitFor(() => expect(result.current.urls).toHaveLength(1));
    expect(result.current.failed).toBe(false);
  });

  it('keeps a single moving GIF moving', async () => {
    const { result } = renderHook(() => useSlides());
    act(() => result.current.add([file('a.gif', 'image/gif')]));
    await waitFor(() => expect(result.current.busy).toBe(false));
    expect(result.current.shape).toBe('original');
  });

  it('leaves the pictures of a saved post alone, but turns a linked one into an upload when others join', async () => {
    const { result } = renderHook(() => useSlides());
    act(() => result.current.load(['https://img.example/a.png']));
    expect(result.current.urls).toEqual(['https://img.example/a.png']);
    expect(api.uploadImage).not.toHaveBeenCalled();
    act(() => result.current.add([file('b.png')]));
    await waitFor(() => expect(result.current.busy).toBe(false));
    expect(api.readImage).toHaveBeenCalledWith('https://img.example/a.png');
    expect(result.current.urls.every((u) => u.startsWith('/uploads/'))).toBe(true);
  });
});

describe('SlideStrip', () => {
  function Strip() {
    const state = useSlides();
    return <><button onClick={() => state.load(['/uploads/u/a.jpg', '/uploads/u/b.jpg', '/uploads/u/c.jpg'])}>load</button><SlideStrip state={state} onAddClick={() => {}} /></>;
  }
  it('reorders with buttons and removes a picture', () => {
    render(<Strip />);
    fireEvent.click(screen.getByText('load'));
    const order = () => screen.getAllByRole('img').map((i) => i.getAttribute('src'));
    expect(screen.getByRole('button', { name: 'Move picture 1 earlier' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Move picture 1 later' }));
    expect(order()).toEqual(['/uploads/u/b.jpg', '/uploads/u/a.jpg', '/uploads/u/c.jpg']);
    fireEvent.click(screen.getByRole('button', { name: 'Remove picture 2' }));
    expect(order()).toEqual(['/uploads/u/b.jpg', '/uploads/u/c.jpg']);
  });
});

describe('feed previews', () => {
  it('swipes through slides', () => {
    render(<SwipeSlides images={['a', 'b']} aspect={0.8} label="Instagram slides" />);
    expect(screen.getByText('1/2')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next slide' }));
    expect(screen.getByAltText('Slide 2 of 2')).toHaveAttribute('src', 'b');
    expect(screen.queryByRole('button', { name: 'Next slide' })).toBeNull();
  });
  it('says how many more pictures a grid hides', () => {
    render(<PhotoGrid images={['a', 'b', 'c', 'd', 'e', 'f']} />);
    expect(screen.getByText('+2')).toBeInTheDocument();
  });
});
