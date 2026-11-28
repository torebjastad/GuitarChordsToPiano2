// Renders piano notes off the main thread (see piano.js).
import { renderNote } from './piano.js';

self.onmessage = (e) => {
  const { midi, rate } = e.data;
  const data = renderNote(midi, rate);
  self.postMessage({ midi, rate, data }, [data.buffer]);
};
