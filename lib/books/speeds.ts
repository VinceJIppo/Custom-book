/** How fast books are read aloud, for the browser and the server. */

/** What an admin can choose (/admin/voices): times as fast as recorded. */
export const SPEEDS = [1, 1.1, 1.2, 1.3, 1.4, 1.5];
/** The device's own voice at speed 1: a little slower than it talks by itself. */
const DEVICE_RATE = 0.9;

export const deviceRate = (speed: number) => Math.round(DEVICE_RATE * speed * 100) / 100;

/** "As recorded", or "20% faster". */
export const speedName = (speed: number) => (speed === 1 ? "As recorded" : `${Math.round((speed - 1) * 100)}% faster`);

/** Plays at this speed from now on. Browsers keep the voice as high or low as it is. The next sound put in the player starts from defaultPlaybackRate. */
export function playAt(el: Pick<HTMLMediaElement, "defaultPlaybackRate" | "playbackRate">, speed: number) {
  el.defaultPlaybackRate = speed;
  el.playbackRate = speed;
}
