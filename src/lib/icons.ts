// Pixel-accurate SVG icons matching Nusa (https://rama2555.github.io/nusa/) and the reference video frames.

type IconDef = {
  viewBox: string;
  body: string;
};

const GLYPH: Record<string, IconDef> = {
  // Transport controls — solid 48px shapes supplied for the player
  play: {
    viewBox: "0 0 48 48",
    body: '<path d="M7.5 2.5C5 4.9 5 5.1 5 24s0 19.1 2.5 21.5c4.2 4.3 7 3.4 21.1-6.8 19.3-13.9 19.3-15.5 0-29.5C14.5-.9 11.7-1.8 7.5 2.5" fill="currentColor"/>',
  },
  pause: {
    viewBox: "0 0 48 48",
    body: '<path d="M2.5 2.5C0 4.9 0 5.1 0 24s0 19.1 2.5 21.5c3.4 3.5 11.2 3.5 14.3.2 2.1-2.2 2.2-3.2 2.2-21.8 0-19.1 0-19.6-2.3-21.7C13.3-1 5.8-.9 2.5 2.5m28.7-.2C29.1 4.5 29 5.5 29 24.1c0 19.1 0 19.6 2.3 21.7 3.4 3.2 10.9 3.1 14.2-.3C48 43.1 48 42.9 48 24s0-19.1-2.5-21.5C42.1-1 34.3-1 31.2 2.3" fill="currentColor"/>',
  },
  prev: {
    viewBox: "0 0 48 48",
    body: '<path d="M12 14.7C5.7 19 .5 23.2.5 24c0 1.9 22.9 17.5 24.4 16.6.6-.4 1.1-3.2 1.1-6.2s.2-5.4.5-5.4 4.6 2.7 9.6 6.1c5 3.3 9.7 5.8 10.5 5.5 2.1-.8 2.1-32.4 0-33.2-.8-.3-5.5 2.2-10.5 5.5-5 3.4-9.2 6.1-9.5 6.1s-.6-2.6-.8-5.7-.8-5.8-1.3-6c-.6-.2-6.2 3.2-12.5 7.4" fill="currentColor"/>',
  },
  next: {
    viewBox: "0 0 48 48",
    body: '<path d="M.7 7.7C.3 8 0 15.5 0 24.2c0 12.8.3 16 1.4 16.4.8.3 5.5-2.2 10.5-5.5 5-3.4 9.3-6.1 9.6-6.1s.5 2.4.5 5.4.5 5.8 1.1 6.2c1.5.9 24.4-14.7 24.4-16.6S24.6 6.5 23.1 7.4c-.6.4-1.1 3.2-1.1 6.2s-.2 5.4-.5 5.4-4.6-2.7-9.5-6C3 7 1.9 6.4.7 7.7" fill="currentColor"/>',
  },

  // Two triangles, split apart so the transport can play its step: the rear
  // one travels forward into the front one on every press.
  prevStep: {
    viewBox: "0 0 48 48",
    body: '<path class="chev chev-in" d="M47 9.2c0-1.6-1.7-2.6-3.1-1.7L23.7 21.3c-1.2.8-1.2 2.6 0 3.4l20.2 13.8c1.4.9 3.1-.1 3.1-1.7z" fill="currentColor"/><path class="chev chev-back" d="M47 9.2c0-1.6-1.7-2.6-3.1-1.7L23.7 21.3c-1.2.8-1.2 2.6 0 3.4l20.2 13.8c1.4.9 3.1-.1 3.1-1.7z" fill="currentColor"/><path class="chev chev-front" d="M26 9.2c0-1.6-1.7-2.6-3.1-1.7L2.7 21.3c-1.2.8-1.2 2.6 0 3.4l20.2 13.8c1.4.9 3.1-.1 3.1-1.7z" fill="currentColor"/>',
  },
  nextStep: {
    viewBox: "0 0 48 48",
    body: '<path class="chev chev-in" d="M1 9.2c0-1.6 1.7-2.6 3.1-1.7l20.2 13.8c1.2.8 1.2 2.6 0 3.4L4.1 38.5C2.7 39.4 1 38.4 1 36.8z" fill="currentColor"/><path class="chev chev-back" d="M1 9.2c0-1.6 1.7-2.6 3.1-1.7l20.2 13.8c1.2.8 1.2 2.6 0 3.4L4.1 38.5C2.7 39.4 1 38.4 1 36.8z" fill="currentColor"/><path class="chev chev-front" d="M22 9.2c0-1.6 1.7-2.6 3.1-1.7l20.2 13.8c1.2.8 1.2 2.6 0 3.4L25.1 38.5c-1.4.9-3.1-.1-3.1-1.7z" fill="currentColor"/>',
  },

  // Lyrics bubble button (from Nusa and frame 020)
  lyrics: {
    viewBox: "0 0 18 16",
    body: '<path class="bub-outline" d="M4 .8h10a3.2 3.2 0 0 1 3.2 3.2v4.6a3.2 3.2 0 0 1-3.2 3.2H8.4L4.6 15l.5-3.2H4A3.2 3.2 0 0 1 .8 8.6V4A3.2 3.2 0 0 1 4 .8z" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="6.3" cy="5.4" r="1.3" fill="currentColor"/><circle cx="11.3" cy="5.4" r="1.3" fill="currentColor"/>',
  },
  lyricsActive: {
    viewBox: "0 0 18 16",
    body: '<path d="M4 .8h10a3.2 3.2 0 0 1 3.2 3.2v4.6a3.2 3.2 0 0 1-3.2 3.2H8.4L4.6 15l.5-3.2H4A3.2 3.2 0 0 1 .8 8.6V4A3.2 3.2 0 0 1 4 .8z" fill="currentColor"/><circle cx="6.3" cy="5.4" r="1.3" fill="#000"/><circle cx="11.3" cy="5.4" r="1.3" fill="#000"/>',
  },

  // Music note (from Nusa feature 1 and compact lyric notch frame 060)
  note: {
    viewBox: "0 0 24 24",
    body: '<circle cx="7.5" cy="17" r="2.6" fill="currentColor"/><circle cx="17" cy="15" r="2.6" fill="currentColor"/><path d="M10.1 17V6l9.5-2v11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  },
  music: {
    viewBox: "0 0 24 24",
    body: '<circle cx="7.5" cy="17" r="2.6" fill="currentColor"/><circle cx="17" cy="15" r="2.6" fill="currentColor"/><path d="M10.1 17V6l9.5-2v11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  },

  // Volume & audio
  volume: {
    viewBox: "0 0 24 24",
    body: '<path d="M11 5L6 9H2v6h4l5 4V5z" fill="currentColor"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  },
  muted: {
    viewBox: "0 0 24 24",
    body: '<path d="M11 5L6 9H2v6h4l5 4V5z" fill="currentColor"/><line x1="23" y1="9" x2="17" y2="15" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><line x1="17" y1="9" x2="23" y2="15" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  },

  // Shelf (Nusa drop tray icon with arrow)
  shelf: {
    viewBox: "-15 -22 30 32",
    body: '<path d="M-10.2-8h20.4l3.2 7.8h-26.8z" fill="rgba(255,255,255,.3)"/><path class="sh-arrow" d="M-1.7-21h3.4v6.5h3.5L0-8.5l-5.2-6H-1.7z" fill="currentColor"/><path d="M-14 1h8.8l1.6 3.2h7.2L5.2 1H14v8h-28z" fill="currentColor"/>',
  },
  tray: {
    viewBox: "-15 -22 30 32",
    body: '<path d="M-10.2-8h20.4l3.2 7.8h-26.8z" fill="rgba(255,255,255,.3)"/><path class="sh-arrow" d="M-1.7-21h3.4v6.5h3.5L0-8.5l-5.2-6H-1.7z" fill="currentColor"/><path d="M-14 1h8.8l1.6 3.2h7.2L5.2 1H14v8h-28z" fill="currentColor"/>',
  },
  folder: {
    viewBox: "0 0 44 44",
    body: '<path d="M4 11a3 3 0 0 1 3-3h10l4 4h16a3 3 0 0 1 3 3v19a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3z" fill="#e8a720"/><path d="M4 16h36v18a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3z" fill="#ffc94d"/>',
  },

  // Headphone / bluetooth (Nusa l-bt)
  earpods: {
    viewBox: "0 0 24 24",
    body: '<path d="M4 15v-3a8 8 0 0 1 16 0v3M4 15h3v5H5a1 1 0 0 1-1-1zM20 15h-3v5h2a1 1 0 0 0 1-1z" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  },
  headphone: {
    viewBox: "0 0 24 24",
    body: '<path d="M4 15v-3a8 8 0 0 1 16 0v3M4 15h3v5H5a1 1 0 0 1-1-1zM20 15h-3v5h2a1 1 0 0 0 1-1z" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  },
  bluetooth: {
    viewBox: "0 0 24 24",
    body: '<path d="m7 7 10 10-5 4V3l5 4L7 17" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>',
  },

  // Display brightness (sun)
  brightness: {
    viewBox: "0 0 24 24",
    body: '<circle cx="12" cy="12" r="4.2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 2.4v2.2M12 19.4v2.2M2.4 12h2.2M19.4 12h2.2M5.2 5.2l1.6 1.6M17.2 17.2l1.6 1.6M18.8 5.2l-1.6 1.6M6.8 17.2l-1.6 1.6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  },

  // Charging / bolt (Nusa l-charge)
  charging: {
    viewBox: "0 0 10 14",
    body: '<path d="M6 0 0 8h4l-1 6 6-8H5z" fill="currentColor"/>',
  },
  bolt: {
    viewBox: "0 0 10 14",
    body: '<path d="M6 0 0 8h4l-1 6 6-8H5z" fill="currentColor"/>',
  },
  alert: {
    viewBox: "0 0 24 24",
    body: '<circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 7v6.5M12 16.5v.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>',
  },
  exclamation: {
    viewBox: "0 0 24 24",
    body: '<path d="M12 4v10M12 18h.01" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/>',
  },
  warning: {
    viewBox: "0 0 24 24",
    body: '<path d="m10.3 3.4-8 14.5A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3.1l-8-14.5a2 2 0 0 0-3.4 0z" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M12 9v5M12 17h.01" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>',
  },

  // Agents tab (CPU chip icon)
  agents: {
    viewBox: "0 0 24 24",
    body: '<rect x="4" y="4" width="16" height="16" rx="2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><rect x="9" y="9" width="6" height="6" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  },

  // Clipboard (header pill quick action)
  clipboard: {
    viewBox: "0 0 24 24",
    body: '<rect x="5.4" y="3.4" width="13.2" height="17.8" rx="2.6" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M9.2 2h5.6a1.2 1.2 0 0 1 1.2 1.2v1.2a.8.8 0 0 1-.8.8H8.8a.8.8 0 0 1-.8-.8V3.2A1.2 1.2 0 0 1 9.2 2z" fill="currentColor"/><path d="M9 9.8h6M9 13h6M9 16.2h3.6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>',
  },

  // Timer tab (dial with a hand)
  timer: {
    viewBox: "0 0 24 24",
    body: '<circle cx="12" cy="13.5" r="7.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 9.6v4l2.6 1.7M9.4 2.4h5.2M12 2.4v3.4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  },

  // Notification bell (ring / note centre)
  bell: {
    viewBox: "0 0 24 24",
    body: '<path d="M6 9.4a6 6 0 0 1 12 0c0 4.6 1.9 5.6 1.9 5.6H4.1s1.9-1 1.9-5.6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M10 19.2a2.2 2.2 0 0 0 4 0" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  },
  bellSlash: {
    viewBox: "0 0 24 24",
    body: '<path d="M10.8 5.1A6 6 0 0 1 18 9.4c0 4.6 1.9 5.6 1.9 5.6H8.2m-4.1 0s1.9-1 1.9-5.6c0-1.1.2-2.1.6-3M10 19.2a2.2 2.2 0 0 0 4 0M3 3l18 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  },

  // Brand marks for coding-agent alerts
  claude: {
    viewBox: "0 0 24 24",
    body: '<path d="m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z" fill="#D97757"/>',
  },
  codex: {
    viewBox: "0 0 24 24",
    body: '<path d="M22.282 9.821a6 6 0 0 0-.516-4.91 6.05 6.05 0 0 0-6.51-2.9A6.065 6.065 0 0 0 4.981 4.18a6 6 0 0 0-3.998 2.9 6.05 6.05 0 0 0 .743 7.097 5.98 5.98 0 0 0 .51 4.911 6.05 6.05 0 0 0 6.515 2.9A6 6 0 0 0 13.26 24a6.06 6.06 0 0 0 5.772-4.206 6 6 0 0 0 3.997-2.9 6.06 6.06 0 0 0-.747-7.073M13.26 22.43a4.48 4.48 0 0 1-2.876-1.04l.141-.081 4.779-2.758a.8.8 0 0 0 .392-.681v-6.737l2.02 1.168a.07.07 0 0 1 .038.052v5.583a4.504 4.504 0 0 1-4.494 4.494M3.6 18.304a4.47 4.47 0 0 1-.535-3.014l.142.085 4.783 2.759a.77.77 0 0 0 .78 0l5.843-3.369v2.332a.08.08 0 0 1-.033.062L9.74 19.95a4.5 4.5 0 0 1-6.14-1.646M2.34 7.896a4.5 4.5 0 0 1 2.366-1.973V11.6a.77.77 0 0 0 .388.677l5.815 3.354-2.02 1.168a.08.08 0 0 1-.071 0l-4.83-2.786A4.504 4.504 0 0 1 2.34 7.872zm16.597 3.855-5.833-3.387L15.119 7.2a.08.08 0 0 1 .071 0l4.83 2.791a4.494 4.494 0 0 1-.676 8.105v-5.678a.79.79 0 0 0-.407-.667m2.01-3.023-.141-.085-4.774-2.782a.78.78 0 0 0-.785 0L9.409 9.23V6.897a.07.07 0 0 1 .028-.061l4.83-2.787a4.5 4.5 0 0 1 6.68 4.66zm-12.64 4.135-2.02-1.164a.08.08 0 0 1-.038-.057V6.075a4.5 4.5 0 0 1 7.375-3.453l-.142.08L8.704 5.46a.8.8 0 0 0-.393.681zm1.097-2.365 2.602-1.5 2.607 1.5v2.999l-2.597 1.5-2.607-1.5Z" fill="#10A37F"/>',
  },
  antigravity: {
    viewBox: "0 0 24 24",
    body: '<path d="M12 24C12 17.373 6.627 12 0 12C6.627 12 12 6.627 12 0C12 6.627 17.373 12 24 12C17.373 12 12 17.373 12 24Z" fill="url(#piko_gemini_grad)"/><defs><linearGradient id="piko_gemini_grad" x1="0" y1="0" x2="24" y2="24" gradientUnits="userSpaceOnUse"><stop stop-color="#4E97FF"/><stop offset="0.5" stop-color="#7C5CFF"/><stop offset="1" stop-color="#FF6B99"/></linearGradient></defs>',
  },
  cursor: {
    viewBox: "0 0 467 532",
    body: '<path d="M457.43 125.94 244.42 2.96a22.13 22.13 0 0 0-22.12 0L9.3 125.94C3.55 129.26 0 135.4 0 142.05v247.99c0 6.65 3.55 12.79 9.3 16.11l213.01 122.98a22.13 22.13 0 0 0 22.12 0l213.01-122.98c5.75-3.32 9.3-9.46 9.3-16.11V142.05c0-6.65-3.55-12.79-9.3-16.11zm-13.38 26.05L238.42 508.15c-1.39 2.4-5.06 1.42-5.06-1.36V273.58c0-4.66-2.49-8.97-6.53-11.31L24.87 145.67c-2.4-1.39-1.42-5.06 1.36-5.06h411.26c5.84 0 9.49 6.33 6.57 11.39h-.01Z" fill="currentColor"/>',
  },
  copilot: {
    viewBox: "0 0 256 208",
    body: '<path d="M205.28 31.36c14.096 14.88 20.016 35.2 22.512 63.68c6.626 0 12.805 1.47 16.976 7.152l7.792 10.56A17.55 17.55 0 0 1 256 123.2v28.688c-.008 3.704-1.843 7.315-4.832 9.504C215.885 187.222 172.35 208 128 208c-49.066 0-98.19-28.273-123.168-46.608c-2.989-2.189-4.825-5.8-4.832-9.504V123.2c0-3.776 1.2-7.424 3.424-10.464l7.792-10.544c4.173-5.657 10.38-7.152 16.992-7.152c2.496-28.48 8.4-48.8 22.512-63.68C77.331 3.165 112.567.06 127.552 0H128c14.72 0 50.4 2.88 77.28 31.36m-77.264 47.376c-3.04 0-6.544.176-10.272.544c-1.312 4.896-3.248 9.312-6.08 12.128c-11.2 11.2-24.704 12.928-31.936 12.928c-6.802 0-13.927-1.42-19.744-5.088c-5.502 1.808-10.786 4.415-11.136 10.912c-.586 12.28-.637 24.55-.688 36.824c-.026 6.16-.05 12.322-.144 18.488c.024 3.579 2.182 6.903 5.44 8.384C79.936 185.92 104.976 192 128.016 192c23.008 0 48.048-6.08 74.512-18.144c3.258-1.48 5.415-4.805 5.44-8.384c.317-18.418.062-36.912-.816-55.312h.016c-.342-6.534-5.648-9.098-11.168-10.912c-5.82 3.652-12.927 5.088-19.728 5.088c-7.232 0-20.72-1.728-31.936-12.928c-2.832-2.816-4.768-7.232-6.08-12.128a106 106 0 0 0-10.24-.544m-26.941 43.93c5.748 0 10.408 4.66 10.408 10.409v19.183c0 5.749-4.66 10.409-10.408 10.409s-10.408-4.66-10.408-10.409v-19.183c0-5.748 4.66-10.408 10.408-10.408m53.333 0c5.749 0 10.409 4.66 10.409 10.409v19.183c0 5.749-4.66 10.409-10.409 10.409c-5.748 0-10.408-4.66-10.408-10.409v-19.183c0-5.749 4.66-10.409 10.408-10.409m-72.785-53.538c-11.162 1.096-20.592 4.793-25.393 9.986c-10.371 11.332-8.204 40.09-2.208 46.177c6.04 6.131 14.708 7.375 30.081 7.233c6.822 0 19.596-1.503 30.081-12.21c4.685-4.498 7.505-15.717 7.217-26.961c-.341-9.102-2.898-16.666-6.689-19.889c-4.179-3.567-13.565-5.247-24.089-4.336m68.961 0c-3.791 3.223-6.348 10.787-6.689 19.889c-.288 11.244 2.532 22.463 7.217 26.961c10.485 10.707 23.259 12.21 30.081 12.21c15.373.142 24.041-1.102 30.081-7.233c5.996-6.087 8.163-34.845-2.208-46.177c-4.801-5.193-14.231-8.89-25.393-9.986c-10.524-.911-19.91.769-24.089 4.336m-48.423 12.658c-2.607 0-5.617.228-9.041.53c.437 1.705.517 3.693.688 5.682c0 1.503-.016 3.023-.24 4.545c3.213-.34 5.96-.34 8.593-.34c2.632 0 5.38 0 8.593.34c-.224-1.522-.24-3.042-.24-4.545c.171-1.989.251-3.977.688-5.682c-3.424-.302-6.434-.53-9.041-.53" fill="currentColor"/>',
  },
  vscode: {
    viewBox: "0 0 24 24",
    body: '<path d="M17.333 2 8.47 9.097 3.385 5.23 0 7.944 5.316 12 0 16.056l3.385 2.715 5.084-3.87L17.333 22 24 19.333V4.667L17.333 2zm.105 5.03v9.94L11.772 12l5.666-4.97zM8.47 10.321l2.26 1.679-2.26 1.679L5.1 12l3.37-1.679z" fill="currentColor"/>',
  },
  opencode: {
    viewBox: "0 0 24 24",
    body: '<path fill-rule="evenodd" d="M16 6H8v12h8V6zm4 16H4V2h16v20z" fill="currentColor"/>',
  },
  trae: {
    viewBox: "0 0 24 24",
    body: '<path d="M4 5h16v3H13.5v11h-3V8H4V5z" fill="currentColor"/><path d="M10.5 12h3v7h-3z" fill="#00e599"/>',
  },
  kiro: {
    viewBox: "0 0 24 24",
    body: '<rect x="3" y="3" width="18" height="18" rx="5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 7v10M8 12l7-5M8 12l7 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  },
  qoder: {
    viewBox: "0 0 24 24",
    body: '<path d="M12 3a8 8 0 0 0-8 8c0 3.7 2.5 6.8 6 7.7V17a6 6 0 1 1 4 0v1.7c3.5-.9 6-4 6-7.7a8 8 0 0 0-8-8zm-1 15v3h2v-3h-2z" fill="currentColor"/>',
  },

  // Settings sidebar: one small, legible mark per section
  ring: {
    viewBox: "0 0 24 24",
    body: '<circle cx="12" cy="12" r="8.3" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="12" r="3.1" fill="currentColor"/>',
  },
  display: {
    viewBox: "0 0 24 24",
    body: '<rect x="2.8" y="4.3" width="18.4" height="12.2" rx="2.2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M9 20.1h6M12 16.6v3.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  },
  appearance: {
    viewBox: "0 0 24 24",
    body: '<circle cx="12" cy="12" r="8.4" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 3.6a8.4 8.4 0 0 1 0 16.8z" fill="currentColor"/>',
  },
  widgets: {
    viewBox: "0 0 24 24",
    body: '<rect x="3.3" y="3.3" width="7.2" height="7.2" rx="2.1" fill="none" stroke="currentColor" stroke-width="1.8"/><rect x="13.5" y="3.3" width="7.2" height="7.2" rx="2.1" fill="none" stroke="currentColor" stroke-width="1.8"/><rect x="3.3" y="13.5" width="7.2" height="7.2" rx="2.1" fill="none" stroke="currentColor" stroke-width="1.8"/><rect x="13.5" y="13.5" width="7.2" height="7.2" rx="2.1" fill="currentColor"/>',
  },
  todo: {
    viewBox: "0 0 24 24",
    body: '<circle cx="12" cy="12" r="8.4" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="m8.2 12.2 2.6 2.5 5-5.2" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>',
  },
  calendar: {
    viewBox: "0 0 24 24",
    body: '<rect x="3.2" y="4.9" width="17.6" height="16.2" rx="3" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M3.2 9.7h17.6M8 2.9v3.4M16 2.9v3.4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><circle cx="8.6" cy="13.6" r="1.15" fill="currentColor"/><circle cx="15.4" cy="13.6" r="1.15" fill="currentColor"/>',
  },
  pomodoro: {
    viewBox: "0 0 24 24",
    body: '<circle cx="12" cy="13.6" r="7" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 6.6c.2-1.9 1.5-3.2 3.4-3.4M12 6.6c-1.1-1.5-2.9-2-4.5-1.4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  },
  wallet: {
    viewBox: "0 0 24 24",
    body: '<rect x="2.8" y="6.4" width="18.4" height="12.4" rx="3.1" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M2.8 10.4h18.4" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M6.4 4.2h10.9" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><circle cx="16.6" cy="14.6" r="1.3" fill="currentColor"/>',
  },
  water: {
    viewBox: "0 0 24 24",
    body: '<path d="M12 3.2c3.7 4.2 5.8 7 5.8 9.7a5.8 5.8 0 1 1-11.6 0C6.2 10.2 8.3 7.4 12 3.2z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
  },
  prayer: {
    viewBox: "0 0 24 24",
    body: '<path d="M15.1 4.1a8.2 8.2 0 1 0 5.2 12.4A9 9 0 0 1 15.1 4.1z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M18.6 3.4v3M17.1 4.9h3" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>',
  },
  hud: {
    viewBox: "0 0 24 24",
    body: '<rect x="2.9" y="5.2" width="18.2" height="8.2" rx="4.1" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8.4 18h7.2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  },
  weather: {
    viewBox: "0 0 24 24",
    body: '<circle cx="12" cy="12" r="4.1" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 2.6v2.2M12 19.2v2.2M2.6 12h2.2M19.2 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M18.7 5.3l-1.6 1.6M6.9 17.1l-1.6 1.6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>',
  },

  // Settings: the gear on the dock, plus the sidebar's own marks
  gear: {
    viewBox: "0 0 24 24",
    body: '<circle cx="12" cy="12" r="3.1" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M19.3 14.9a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5v.2a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-1.1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H2.8a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.5-1.1 1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V2.8a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V9a1.6 1.6 0 0 0 1.5 1h.2a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  },
  sliders: {
    viewBox: "0 0 24 24",
    body: '<path d="M3.4 7.6h9.2M17.8 7.6h2.8M3.4 16.4h2.8M11.4 16.4h9.2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><circle cx="15.2" cy="7.6" r="2.4" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="8.8" cy="16.4" r="2.4" fill="none" stroke="currentColor" stroke-width="1.8"/>',
  },
  info: {
    viewBox: "0 0 24 24",
    body: '<circle cx="12" cy="12" r="8.6" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 11v5.2M12 7.8v.1" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>',
  },

  // Utility
  ai: {
    viewBox: "0 0 24 24",
    body: '<path d="M12 2l2.4 6.6L21 11l-6.6 2.4L12 20l-2.4-6.6L3 11l6.6-2.4L12 2z" fill="currentColor"/><circle cx="19" cy="5" r="1.5" fill="currentColor"/><circle cx="5" cy="19" r="1.5" fill="currentColor"/>',
  },
  sparkle: {
    viewBox: "0 0 24 24",
    body: '<path d="M12 2l2.4 6.6L21 11l-6.6 2.4L12 20l-2.4-6.6L3 11l6.6-2.4L12 2z" fill="currentColor"/>',
  },
  close: {
    viewBox: "0 0 24 24",
    body: '<path d="M17.5 6.5 6.5 17.5M6.5 6.5l11 11" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>',
  },
  // An answer's tick (Isle's isle-check-symbolic): round caps, generous weight.
  check: {
    viewBox: "0 0 24 24",
    body: '<path d="m5.4 12.6 4.3 4.3 8.9-9.2" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>',
  },
  keyboard: {
    viewBox: "0 0 24 24",
    body: '<rect x="2.5" y="5.5" width="19" height="13" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M6 9.5h.01M10 9.5h.01M14 9.5h.01M18 9.5h.01M6 13h.01M18 13h.01M9 15h6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  },
  bin: {
    viewBox: "0 0 24 24",
    body: '<path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  },
  paperclip: {
    viewBox: "0 0 24 24",
    body: '<path d="M20.5 11.5 12 20a5 5 0 0 1-7-7l8-8a3.4 3.4 0 0 1 4.8 4.8l-8 8a1.9 1.9 0 0 1-2.7-2.7l7.2-7.2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  },
  copy: {
    viewBox: "0 0 24 24",
    body: '<rect x="9" y="9" width="11.5" height="11.5" rx="2.4" fill="none" stroke="currentColor" stroke-width="2"/><path d="M6.5 15H5.2A2.2 2.2 0 0 1 3 12.8V5.2A2.2 2.2 0 0 1 5.2 3h7.6A2.2 2.2 0 0 1 15 5.2v1.3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  },
  history: {
    viewBox: "0 0 24 24",
    body: '<path d="M3.2 12a8.8 8.8 0 1 0 2.7-6.4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M3 4.4v4.4h4.4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M12 7.8V12l3.2 2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  },
  plus: {
    viewBox: "0 0 24 24",
    body: '<path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  },

  // Ask-Piko command marks
  search: {
    viewBox: "0 0 24 24",
    body: '<circle cx="10.8" cy="10.8" r="6.4" fill="none" stroke="currentColor" stroke-width="1.9"/><path d="m15.6 15.6 4.4 4.4" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>',
  },
  globe: {
    viewBox: "0 0 24 24",
    body: '<circle cx="12" cy="12" r="8.6" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M3.6 12h16.8M12 3.4c2.3 2.4 3.5 5.4 3.5 8.6s-1.2 6.2-3.5 8.6c-2.3-2.4-3.5-5.4-3.5-8.6s1.2-6.2 3.5-8.6z" fill="none" stroke="currentColor" stroke-width="1.7"/>',
  },
  code: {
    viewBox: "0 0 24 24",
    body: '<path d="m8.6 8.2-4 3.8 4 3.8M15.4 8.2l4 3.8-4 3.8M13.6 5.4l-3.2 13.2" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>',
  },
  key: {
    viewBox: "0 0 24 24",
    body: '<circle cx="8" cy="12" r="3.4" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M11.4 12H21m-3.2 0v3m-3.2-3v2.4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  },
  hash: {
    viewBox: "0 0 24 24",
    body: '<path d="M9.4 3.8 7.6 20.2M16.4 3.8l-1.8 16.4M4.4 9h15.2M3.6 15h15.2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  },
  news: {
    viewBox: "0 0 24 24",
    body: '<path d="M4 5.4h12.6v14H5.6A1.6 1.6 0 0 1 4 17.8z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M16.6 8.6H20v9.2a1.6 1.6 0 0 1-1.6 1.6h-1.8z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M7 9h6.6M7 12.2h6.6M7 15.4h4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>',
  },
  image: {
    viewBox: "0 0 24 24",
    body: '<rect x="3.4" y="4.6" width="17.2" height="14.8" rx="2.6" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="8.6" cy="9.6" r="1.7" fill="currentColor"/><path d="m4.6 17.4 5-5 3.6 3.6 2.6-2.6 3.8 3.8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  },
  chart: {
    viewBox: "0 0 24 24",
    body: '<path d="M4 19.4h16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M6.6 16V11M11 16V6.4M15.4 16v-7M19.8 16v-3.4" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/>',
  },
  disk: {
    viewBox: "0 0 24 24",
    body: '<rect x="3.2" y="4.4" width="17.6" height="7" rx="2.2" fill="none" stroke="currentColor" stroke-width="1.8"/><rect x="3.2" y="12.6" width="17.6" height="7" rx="2.2" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="7.2" cy="7.9" r="1.15" fill="currentColor"/><circle cx="7.2" cy="16.1" r="1.15" fill="currentColor"/>',
  },
  wifi: {
    viewBox: "0 0 24 24",
    body: '<path d="M2.6 8.6a14 14 0 0 1 18.8 0M5.8 12a9.2 9.2 0 0 1 12.4 0M9 15.4a4.4 4.4 0 0 1 6 0" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/><circle cx="12" cy="19" r="1.3" fill="currentColor"/>',
  },
  clock: {
    viewBox: "0 0 24 24",
    body: '<circle cx="12" cy="12" r="8.6" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 7.4V12l3.2 2" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>',
  },
  translate: {
    viewBox: "0 0 24 24",
    body: '<path d="M3.4 6.2h8M7.4 4.2v2M9.6 6.2c-.4 3.1-2.4 5.6-5.4 6.9M5 9.2c.9 2.1 2.6 3.6 4.8 4.4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="m12.4 19.6 3.6-8.8 3.6 8.8M13.8 16.6h4.4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  },
  pulse: {
    viewBox: "0 0 24 24",
    body: '<path d="M2.6 12.4h4l2.2-5.6 3.4 10.4 2.6-6.4 1.8 3.2h4.8" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>',
  },
};

export type GlyphName = keyof typeof GLYPH;

export function icon(name: GlyphName, className = ""): string {
  const def = GLYPH[name];
  if (!def) return "";
  const cls = className ? ` class="${className}"` : "";
  return `<svg viewBox="${def.viewBox}"${cls} aria-hidden="true">${def.body}</svg>`;
}
