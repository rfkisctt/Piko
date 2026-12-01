/* Language names for the Translate window, plus a local detector.

   The detector is deliberately offline: scripts are decisive (a Japanese
   kana, a Cyrillic letter), and for Latin letters a handful of very common
   function words separate the usual suspects. It only has to be right enough
   to preselect the source pane — the model still reads the actual text. */

export type Lang = { code: string; label: string };

export const LANGS: Lang[] = [
  { code: "auto", label: "Detect language" },
  { code: "id", label: "Indonesian" },
  { code: "en", label: "English" },
  { code: "ms", label: "Malay" },
  { code: "es", label: "Spanish" },
  { code: "fr", label: "French" },
  { code: "de", label: "German" },
  { code: "pt", label: "Portuguese" },
  { code: "it", label: "Italian" },
  { code: "nl", label: "Dutch" },
  { code: "sv", label: "Swedish" },
  { code: "da", label: "Danish" },
  { code: "no", label: "Norwegian" },
  { code: "fi", label: "Finnish" },
  { code: "pl", label: "Polish" },
  { code: "cs", label: "Czech" },
  { code: "ro", label: "Romanian" },
  { code: "hu", label: "Hungarian" },
  { code: "tr", label: "Turkish" },
  { code: "vi", label: "Vietnamese" },
  { code: "tl", label: "Filipino" },
  { code: "ru", label: "Russian" },
  { code: "uk", label: "Ukrainian" },
  { code: "ar", label: "Arabic" },
  { code: "fa", label: "Persian" },
  { code: "he", label: "Hebrew" },
  { code: "hi", label: "Hindi" },
  { code: "bn", label: "Bengali" },
  { code: "ta", label: "Tamil" },
  { code: "th", label: "Thai" },
  { code: "zh", label: "Chinese" },
  { code: "ja", label: "Japanese" },
  { code: "ko", label: "Korean" },
  { code: "el", label: "Greek" },
];

const WORDS: Record<string, string[]> = {
  id: ["yang", "dan", "tidak", "saya", "kamu", "aku", "itu", "ini", "dengan", "untuk", "bisa", "sudah", "belum", "kalau", "apa", "banget", "aja", "gak", "nggak", "tolong", "dari", "juga", "karena"],
  en: ["the", "and", "you", "is", "are", "to", "of", "that", "it", "this", "with", "for", "have", "not", "what", "how", "please", "from", "was", "were", "there", "would"],
  ms: ["yang", "dan", "tidak", "saya", "awak", "anda", "ini", "dengan", "untuk", "boleh", "sudah", "belum", "kalau", "apa", "dari", "juga", "kerana"],
  es: ["el", "la", "los", "las", "de", "que", "y", "en", "un", "una", "es", "por", "para", "con", "no", "muy", "pero", "como", "esto"],
  fr: ["le", "la", "les", "des", "de", "et", "est", "un", "une", "que", "qui", "pour", "avec", "pas", "dans", "sur", "je", "vous", "nous", "très"],
  de: ["der", "die", "das", "und", "ist", "nicht", "ein", "eine", "mit", "für", "auf", "ich", "du", "wir", "sich", "auch", "aber", "wie", "sehr"],
  pt: ["o", "a", "os", "as", "de", "que", "e", "em", "um", "uma", "é", "para", "com", "não", "muito", "mas", "como", "isso", "você"],
  it: ["il", "la", "gli", "le", "di", "che", "e", "in", "un", "una", "è", "per", "con", "non", "molto", "ma", "come", "questo", "sono"],
  nl: ["de", "het", "een", "en", "is", "niet", "van", "dat", "met", "voor", "op", "ik", "je", "wij", "ook", "maar", "hoe", "heel"],
  sv: ["och", "att", "det", "som", "är", "för", "med", "inte", "jag", "du", "vi", "på", "har", "men", "hur", "mycket"],
  da: ["og", "at", "det", "som", "er", "for", "med", "ikke", "jeg", "du", "vi", "på", "har", "men", "hvordan", "meget"],
  no: ["og", "at", "det", "som", "er", "for", "med", "ikke", "jeg", "du", "vi", "på", "har", "men", "hvordan", "veldig"],
  fi: ["ja", "on", "ei", "että", "se", "minä", "sinä", "me", "te", "mutta", "kuinka", "hyvin", "kanssa"],
  pl: ["i", "w", "nie", "jest", "się", "na", "to", "że", "jak", "ale", "bardzo", "dla", "z"],
  cs: ["a", "v", "není", "je", "se", "na", "to", "že", "jak", "ale", "velmi", "pro", "z"],
  ro: ["și", "în", "nu", "este", "se", "la", "că", "cum", "dar", "foarte", "pentru", "cu"],
  hu: ["és", "a", "az", "nem", "van", "hogy", "mint", "de", "nagyon", "számára", "val"],
  tr: ["ve", "bir", "bu", "için", "ile", "değil", "çok", "ama", "nasıl", "olan", "daha"],
  vi: ["và", "của", "là", "không", "tôi", "bạn", "này", "được", "những", "rất", "nhưng", "cho"],
  tl: ["ang", "ng", "mga", "hindi", "ako", "ikaw", "ito", "para", "may", "naman", "sobrang"],
};

const SCRIPTS: Array<{ code: string; test: RegExp }> = [
  { code: "ja", test: /[\u3040-\u30ff]/ },
  { code: "zh", test: /[\u4e00-\u9fff]/ },
  { code: "ko", test: /[\uac00-\ud7af\u1100-\u11ff]/ },
  { code: "ru", test: /[\u0400-\u04ff]/ },
  { code: "ar", test: /[\u0600-\u06ff]/ },
  { code: "he", test: /[\u0590-\u05ff]/ },
  { code: "hi", test: /[\u0900-\u097f]/ },
  { code: "bn", test: /[\u0980-\u09ff]/ },
  { code: "ta", test: /[\u0b80-\u0bff]/ },
  { code: "th", test: /[\u0e00-\u0e7f]/ },
  { code: "el", test: /[\u0370-\u03ff]/ },
  { code: "fa", test: /[\u06a9\u06af\u06cc]/ },
];

export function labelOf(code: string): string {
  return LANGS.find((lang) => lang.code === code)?.label ?? code;
}

export function detectLanguage(text: string): Lang {
  const sample = text.slice(0, 900);
  for (const script of SCRIPTS) {
    if (script.test.test(sample)) {
      // Japanese uses kanji too, so it is checked before han characters.
      return { code: script.code, label: labelOf(script.code) };
    }
  }
  const words = sample.toLowerCase().match(/[a-zà-ÿ']+/g) ?? [];
  if (!words.length) return { code: "en", label: labelOf("en") };
  const unique = new Set(words);
  let best = { code: "en", score: 0 };
  for (const [code, list] of Object.entries(WORDS)) {
    let score = 0;
    for (const word of list) if (unique.has(word)) score += 1;
    // Indonesian and Malay share most of these words; the tie goes to
    // Indonesian because that is the user's own default.
    if (score > best.score || (score > 0 && score === best.score && code === "id")) {
      best = { code, score };
    }
  }
  return { code: best.code, label: labelOf(best.code) };
}
