type InstallDevice = Pick<Navigator, "userAgent" | "maxTouchPoints"> & { standalone?: boolean };

export const STANDALONE_DISPLAY = "(display-mode: standalone)";

export function isStandaloneChat(device: InstallDevice, standaloneDisplay: boolean) {
  return standaloneDisplay || device.standalone === true;
}

export function requiresAppleHomeScreen(device: InstallDevice, standaloneDisplay: boolean) {
  const appleMobile = /iPhone|iPad|iPod/i.test(device.userAgent)
    || /Macintosh/i.test(device.userAgent) && device.maxTouchPoints > 1;
  return appleMobile && !isStandaloneChat(device, standaloneDisplay);
}

export function observeChatDisplayMode(notify: () => void) {
  const query = window.matchMedia(STANDALONE_DISPLAY);
  query.addEventListener("change", notify);
  return () => query.removeEventListener("change", notify);
}
