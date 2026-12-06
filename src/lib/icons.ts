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

  // Display brightness (sun)
  brightness: {
    viewBox: "0 0 24 24",
    body: '<circle cx="12" cy="12" r="4.2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 2.4v2.2M12 19.4v2.2M2.4 12h2.2M19.4 12h2.2M5.2 5.2l1.6 1.6M17.2 17.2l1.6 1.6M18.8 5.2l-1.6 1.6M6.8 17.2l-1.6 1.6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  },

  // Charging / bolt (Nusa l-charge)
  alert: {
    viewBox: "0 0 24 24",
    body: '<circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 7v6.5M12 16.5v.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>',
  },
  exclamation: {
    viewBox: "0 0 24 24",
    body: '<path d="M12 4v10M12 18h.01" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/>',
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
  wallet: {
    viewBox: "0 0 24 24",
    body: '<rect x="2.8" y="6.4" width="18.4" height="12.4" rx="3.1" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M2.8 10.4h18.4" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M6.4 4.2h10.9" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><circle cx="16.6" cy="14.6" r="1.3" fill="currentColor"/>',
  },
  prayer: {
    viewBox: "0 0 24 24",
    body: '<path d="M21.64 13a9 9 0 1 1-10.63-10.63A7 7 0 0 0 21.64 13z" fill="currentColor"/>',
  },
  mosque: {
    viewBox: "0 0 24 24",
    body: '<path d="M7 8h10c.3 0 .6.1.8.1.1-.3.2-.7.2-1 0-1.3-.6-2.5-1.7-3.2L12 1 7.7 3.8C6.7 4.6 6 5.8 6 7.1c0 .4.1.7.2 1.1.2-.1.5-.2.8-.2ZM24 7c0-1.1-2-3-2-3s-2 1.9-2 3c0 .7.4 1.4 1 1.7V13h-2v-2a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2v2H3V8.7C3.6 8.4 4 7.7 4 7c0-1.1-2-3-2-3S0 5.9 0 7c0 .7.4 1.4 1 1.7V21h9v-4a2 2 0 0 1 4 0v4h9V8.7c.6-.3 1-1 1-1.7Z" fill="currentColor"/>',
  },
  cross: {
    viewBox: "0 0 24 24",
    body: '<path d="M10.5 2h3.0v6H19v3h-5.5v11h-3V11H5V8h5.5z" fill="currentColor"/>',
  },
  starDavid: {
    viewBox: "0 0 24 24",
    body: '<path d="m12 2-2.9 5H3.3l3 5-3 5h5.8l2.9 5 2.9-5h5.8l-3-5 3-5h-5.8L12 2Zm0 3 1.2 2h-2.4L12 5ZM8.2 8.5l-1.1 2-1.2-2h2.3Zm1.8 0h4l2 3.5-2 3.5h-4L8 12l2-3.5Zm8 0-1.2 2-1.1-2H18Zm-11 5 1.2 2H5.9L7 13.5Zm9.9 0 1.2 2h-2.3l1.1-2Zm-3.6 3.5L12 19l-1.2-2h2.5Z" fill="currentColor"/>',
  },
  om: {
    viewBox: "0 0 24 24",
    body: '<path d="m15 2-1.5 1.5L15 5l1.5-1.5L15 2Zm-4 1c-1 6 6 7 9 3l-2-1.5C17 6 13 8 11 3ZM9 7C7 7 4.5 8.5 4.5 8.5L6 11c1-1 3-1.5 4-.5 2 1-1 3.5-3 2.5v3.5c3-1.5 5 0 4 2.5-3 4.5-8-1.5-8-4.5-2 6 3 9 6 9s5-2 3.5-7H14c-1.5 4.5 3.5 8.5 7 2.5 1-2 1-8.5-4-8.5-4 0-3 5.5-6.5 4C14 11 12 7 9 7Zm10 5c3 3-4 9-4 3 0-2 2-4.5 4-3Z" fill="currentColor"/>',
  },
  dharmachakra: {
    viewBox: "0 0 24 24",
    body: '<path d="M11 2V3C9.27 3.2 7.69 3.9 6.4 4.94L5.64 4.18L4.22 5.6L5 6.35C3.9 7.68 3.21 9.3 3 11H2V13H3C3.21 14.68 3.9 16.26 5 17.56L4.22 18.32L5.64 19.74L6.39 19C7.71 20.07 9.3 20.77 11 21V22H13V21C14.69 20.77 16.29 20.07 17.6 19L18.36 19.74L19.78 18.32L19 17.57C20.1 16.27 20.79 14.68 21 13H22V11H21C20.79 9.3 20.1 7.69 19 6.36L19.78 5.6L18.36 4.18L17.61 4.94C16.29 3.87 14.69 3.2 13 3V2H11M11 5V8L10 8.5L7.81 6.35C8.72 5.67 9.81 5.17 11 5M13 5C14.16 5.18 15.26 5.64 16.2 6.35L14 8.5L13 8V5M6.4 7.76L8.5 10L8 11H5C5.16 9.84 5.7 8.7 6.39 7.75L6.4 7.76M17.6 7.76C18.33 8.71 18.81 9.82 19 11H16L15.5 10L17.61 7.76H17.6M12 10C13.12 10 14 10.88 14 12C14 13.12 13.12 14 12 14C10.88 14 10 13.12 10 12C10 10.88 10.88 10 12 10M5 13H8L8.57 14L6.39 16.15C5.67 15.24 5.19 14.16 5 13V13M16 13H19C18.81 14.15 18.33 15.24 17.61 16.16L15.5 14L16 13M10 15.5L11 16V19C9.83 18.8 8.73 18.31 7.8 17.57L10 15.5M14 15.5L16.19 17.57C15.28 18.25 14.19 18.83 13 19V16L14 15.5Z" fill="currentColor"/>',
  },
  khanda: {
    viewBox: "0 0 24 24",
    body: '<path d="M16 20c3.7-2 6-4.7 6-8 0-2.7-1.5-5.1-4.1-7h-.1c1.2 1.4 1.9 3.1 1.9 5 0 3-1.7 5-4.2 6.8 0 0-1.1.7-2.5 1.6v-1.1l2-1.3s-.2-.6-.4-1.5c2-.9 3.4-2.8 3.4-5 0-2.2-1.4-4.1-3.4-4.9.2-.9.4-1.6.4-1.6l-3-2-3 2s.2.6.4 1.6C7.4 5.5 6 7.3 6 9.5c0 2.2 1.4 4.1 3.4 5-.2.9-.4 1.5-.4 1.5l2 1.3v1.1c-1.4-.9-2.5-1.6-2.5-1.6C6 15 4.3 13 4.3 10c0-1.9.7-3.7 1.9-5H6.1C3.5 6.9 2 9.3 2 12c0 3.3 2.3 6 6 8l1-1.5 1.9 1.2L7.3 22 8 23l3-1.9V23h2v-1.9l3 1.9.7-1-3.6-2.3 1.9-1.2 1 1.5Zm.8-10.5c0 1.6-1 3-2.4 3.7-.2-1-.4-2.1-.4-3.2 0-1.3.2-2.9.4-4.1 1.5.7 2.4 2.1 2.4 3.6Zm-9.5 0c0-1.5.9-2.9 2.3-3.6.2 1.2.4 2.8.4 4.1 0 1.1-.1 2.2-.3 3.2-1.5-.7-2.4-2.1-2.4-3.7Z" fill="currentColor"/>',
  },
  yinYang: {
    viewBox: "0 0 24 24",
    body: '<path d="M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20Zm0 2a8 8 0 0 0 0 16 4 4 0 0 1-4-4 4 4 0 0 1 4-4 4 4 0 0 0 0-8Zm0 2.5A1.5 1.5 0 1 1 12 9.5a1.5 1.5 0 0 1 0-3Zm0 8A1.5 1.5 0 1 0 12 17.5a1.5 1.5 0 0 0 0-3Z" fill="currentColor"/>',
  },
  hud: {
    viewBox: "0 0 24 24",
    body: '<rect x="2.9" y="5.2" width="18.2" height="8.2" rx="4.1" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8.4 18h7.2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  },
  weather: {
    viewBox: "0 0 24 24",
    body: '<circle cx="12" cy="12" r="4.1" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 2.6v2.2M12 19.2v2.2M2.6 12h2.2M19.2 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M18.7 5.3l-1.6 1.6M6.9 17.1l-1.6 1.6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>',
  },
  github: {
    viewBox: "0 0 16 16",
    body: '<path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z" fill="currentColor"/>',
  },
  social: {
    viewBox: "0 0 24 24",
    body: '<circle cx="12" cy="12" r="3.4" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M15.4 8.6v6.2a2.5 2.5 0 0 0 5 0V12a8.4 8.4 0 1 0-3.2 6.6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>',
  },
  // The Social tab wears the networks' own marks, drawn in currentColor so the
  // notch can keep them white.
  tiktok: {
    viewBox: "0 0 24 24",
    body: '<path d="M12.53 0h3.9a5.8 5.8 0 0 0 1.75 4.16A5.9 5.9 0 0 0 22.42 6v4.03a9.6 9.6 0 0 1-4.2-.97 10 10 0 0 1-1.62-.93c-.01 2.92.01 5.84-.02 8.75a6.9 6.9 0 0 1-1.35 3.94A6.9 6.9 0 0 1 9.3 24a7.2 7.2 0 0 1-4.08-1.03 7.4 7.4 0 0 1-3.65-5.71 8 8 0 0 1-.01-1.49 7.4 7.4 0 0 1 2.58-4.96 7.5 7.5 0 0 1 6.15-1.72c.02 1.48-.04 2.96-.04 4.44a3.9 3.9 0 0 0-3.02.37 3.6 3.6 0 0 0-1.36 1.75c-.21.51-.15 1.07-.14 1.61.24 1.64 1.82 3.02 3.5 2.87a3.3 3.3 0 0 0 2.77-1.61c.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07z" fill="currentColor"/>',
  },
  instagram: {
    viewBox: "0 0 24 24",
    body: '<path d="M12 0C8.74 0 8.33.02 7.05.07 5.78.13 4.9.33 4.14.63a5.9 5.9 0 0 0-2.13 1.38A5.9 5.9 0 0 0 .63 4.14C.33 4.9.13 5.78.07 7.05.02 8.33 0 8.74 0 12s.02 3.67.07 4.95c.06 1.28.26 2.15.56 2.91a5.9 5.9 0 0 0 1.38 2.13 5.9 5.9 0 0 0 2.13 1.38c.76.3 1.64.5 2.91.56C8.33 23.99 8.74 24 12 24s3.67-.02 4.95-.07c1.28-.06 2.15-.26 2.91-.56a5.9 5.9 0 0 0 2.13-1.38 5.9 5.9 0 0 0 1.38-2.13c.3-.76.5-1.64.56-2.91.05-1.28.07-1.69.07-4.95s-.02-3.67-.07-4.95c-.06-1.28-.26-2.15-.56-2.91a5.9 5.9 0 0 0-1.38-2.13A5.9 5.9 0 0 0 19.86.63c-.76-.3-1.64-.5-2.91-.56C15.67.02 15.26 0 12 0zm0 2.16c3.2 0 3.58.02 4.85.07 1.17.06 1.8.25 2.23.42.56.22.96.48 1.38.9.42.41.68.81.9 1.38.16.42.36 1.06.41 2.23.06 1.27.07 1.65.07 4.84s-.02 3.59-.07 4.85c-.06 1.17-.26 1.8-.42 2.23-.22.56-.48.96-.9 1.38-.41.42-.82.68-1.38.9-.42.16-1.07.36-2.24.41-1.27.06-1.65.07-4.86.07s-3.59-.02-4.86-.07c-1.17-.06-1.82-.26-2.24-.42a3.7 3.7 0 0 1-1.38-.9c-.42-.42-.69-.82-.9-1.38-.17-.42-.36-1.07-.42-2.24-.05-1.26-.06-1.65-.06-4.84s.02-3.59.06-4.86c.06-1.17.26-1.81.42-2.23.21-.57.48-.96.9-1.38.42-.42.81-.69 1.38-.9.42-.17 1.05-.36 2.22-.42 1.28-.05 1.65-.06 4.86-.06zM12 5.84a6.16 6.16 0 1 0 0 12.32 6.16 6.16 0 0 0 0-12.32zM12 16a4 4 0 1 1 0-8 4 4 0 0 1 0 8zm7.85-10.4a1.44 1.44 0 1 1-2.88 0 1.44 1.44 0 0 1 2.88 0z" fill="currentColor"/>',
  },
  x: {
    viewBox: "0 0 24 24",
    body: '<path d="M18.9 1.15h3.68l-8.04 9.19L24 22.85h-7.4l-5.8-7.59-6.64 7.59H.46l8.6-9.83L0 1.15h7.6l5.24 6.93zM17.6 20.64h2.04L6.48 3.24H4.3z" fill="currentColor"/>',
  },
  threads: {
    viewBox: "0 0 24 24",
    body: '<path d="M12.19 24h-.01c-3.58-.02-6.33-1.2-8.18-3.51C2.35 18.44 1.5 15.59 1.47 12.01v-.02c.03-3.58.88-6.43 2.53-8.48C5.85 1.2 8.6.02 12.18 0h.01c2.75.02 5.04.73 6.83 2.1 1.68 1.29 2.86 3.13 3.51 5.47l-2.04.57c-1.1-3.96-3.9-5.98-8.3-6.02-2.91.02-5.11.94-6.54 2.72-1.32 1.65-2.01 4.06-2.04 7.16.03 3.09.72 5.5 2.06 7.16 1.43 1.78 3.63 2.7 6.54 2.72 2.62-.02 4.36-.63 5.8-2.05 1.65-1.61 1.62-3.59 1.09-4.8-.31-.71-.87-1.3-1.63-1.75-.19 1.35-.62 2.45-1.28 3.27-.89 1.1-2.14 1.7-3.73 1.79-1.2.07-2.36-.22-3.26-.8a3.63 3.63 0 0 1-1.75-2.96c-.07-1.19.41-2.29 1.33-3.08.88-.76 2.12-1.21 3.58-1.29a13.9 13.9 0 0 1 3.02.14c-.13-.74-.38-1.33-.75-1.76-.51-.58-1.31-.88-2.36-.89h-.03c-.84 0-1.99.23-2.72 1.32l-1.76-.96c.98-1.45 2.57-2.26 4.48-2.26h.04c3.19.02 5.1 1.98 5.29 5.39.11.05.22.09.32.14 1.49.7 2.58 1.76 3.15 3.07.8 1.82.87 4.79-1.55 7.16-1.85 1.81-4.09 2.63-7.27 2.65Zm1-11.69c-.24 0-.49.01-.74.02-1.84.1-2.98.95-2.92 2.14.07 1.26 1.45 1.84 2.78 1.77 1.22-.07 2.82-.54 3.09-3.71a10.5 10.5 0 0 0-2.21-.22Z" fill="currentColor"/>',
  },
  bluesky: {
    viewBox: "0 0 24 24",
    body: '<path d="M12 10.8C10.91 8.69 7.95 4.75 5.2 2.81 2.57.94 1.56 1.27.9 1.57.14 1.91 0 3.08 0 3.77c0 .69.38 5.65.62 6.48.82 2.74 3.71 3.66 6.38 3.36l.42-.05-.42.05c-3.91.58-7.39 2-2.83 7.08 5.01 5.19 6.87-1.11 7.82-4.31.96 3.2 2.05 9.27 7.73 4.31 4.27-4.31 1.17-6.5-2.74-7.08a8.74 8.74 0 0 1-.42-.05l.42.05c2.67.3 5.57-.62 6.38-3.36.25-.83.62-5.79.62-6.48 0-.69-.14-1.86-.9-2.2-.66-.3-1.66-.63-4.3 1.24C16.05 4.75 13.09 8.69 12 10.8Z" fill="currentColor"/>',
  },
  sysmon: {
    viewBox: "0 0 24 24",
    body: '<path d="M3 12h3.5l2.2-5.5 3.6 11 2.5-5.5H21" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  },

  // Settings: the gear on the dock, plus the sidebar's own marks
  gear: {
    viewBox: "0 0 24 24",
    body: '<circle cx="12" cy="12" r="3.1" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M19.3 14.9a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5v.2a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-1.1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H2.8a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.5-1.1 1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V2.8a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V9a1.6 1.6 0 0 0 1.5 1h.2a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  },
  info: {
    viewBox: "0 0 24 24",
    body: '<circle cx="12" cy="12" r="8.6" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 11v5.2M12 7.8v.1" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>',
  },

  // Utility
  ai: {
    viewBox: "225 274 590 543",
    body: '<path d="M273.500 771.107C265.060 762.382 258.136 752.588 252.800 741.700C235.758 706.921 240.395 669.178 257.033 635.250C260.667 627.840 264.317 620.247 269.142 613.500C275.077 605.201 281.273 597.019 288.202 589.500C309.435 566.460 337.650 549.333 366.500 537.793C368.508 536.990 370.464 536.006 372.500 535.278C377.400 533.525 382.542 532.313 387.500 530.755C396.357 527.971 405.407 526.431 414.500 524.615C445.947 518.333 479.609 520.052 511.214 524.214C518.309 525.149 525.464 525.950 532.500 527.220C539.868 528.551 547.162 530.337 554.500 531.765C563.178 533.454 571.892 535.135 580.500 537.202C597.705 541.334 615.893 546.055 633.500 547.850C659.022 550.453 683.936 546.689 702.183 527.132C709.377 519.421 713.541 512.483 716.804 502.500C719.118 495.422 719.307 487.156 718.287 479.833C717.371 473.259 715.295 467.057 712.218 461.167C708.078 453.244 702.308 446.411 695.500 440.635C672.805 421.381 646.043 418.975 617.500 419.925C608.667 420.219 599.863 421.417 591.100 422.514C572.508 424.843 553.903 427.764 535.500 431.342C533.488 431.733 531.515 432.335 529.500 432.708C520.820 434.314 512.160 435.965 503.500 437.752C500.854 438.298 498.132 438.577 495.500 439.153C485.502 441.343 475.516 443.628 465.500 445.703C462.521 446.320 459.473 446.660 456.500 447.319C448.818 449.021 441.132 450.828 433.500 452.679C427.561 454.118 421.474 455.009 415.500 456.282C392.855 461.109 370.453 467.472 347.500 470.853C315.778 475.526 280.572 470.207 267.978 436.167C266.072 431.015 265.250 424.976 265.036 419.500C264.193 397.974 274.486 377.438 286.869 360.500C308.113 331.442 338.368 309.789 372.500 298.519C386.827 293.789 401.443 290.425 416.500 288.916C430.688 287.494 445.066 288.064 459.303 288.063L508.951 288.061C536.408 288.059 563.866 288.087 591.324 287.995C614.103 287.918 637.010 287.161 659.500 291.415C698.326 298.759 734.511 318.825 760.744 348.500C768.950 357.783 776.121 368.530 781.849 379.500C782.697 381.124 783.318 382.867 784.151 384.500C790.093 396.151 794.374 408.741 797.193 421.500C801.251 439.868 803.150 458.681 801.771 477.500C797.359 537.729 764.514 596.495 708.500 622.818C686.036 633.374 661.900 638.813 637.500 642.745C617.814 645.918 597.811 648.055 578.500 653.166C560.136 658.026 542.700 665.253 526.500 675.238C501.201 690.831 480.420 713.205 461.109 735.500C456.003 741.395 450.974 747.475 445.500 753.041C444.339 754.222 443.049 755.290 441.918 756.500C440.726 757.775 439.713 759.218 438.528 760.500C435.701 763.556 432.521 766.252 429.500 769.104C410.472 787.067 389.921 798.234 364.000 802.480C355.993 803.791 347.569 803.865 339.500 803.126C327.959 802.068 317.089 798.730 306.500 794.178C294.234 788.905 282.793 780.713 273.500 771.107Z" fill="currentColor" fill-rule="evenodd"/>',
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
