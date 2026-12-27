import { findBays, type Pixels } from "./detect";

// Runs the scan in the background, so the page stays smooth.
onmessage = (e: MessageEvent<Pixels>) => postMessage(findBays(e.data));
