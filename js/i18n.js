/**
 * Nigerian language greetings — shared by the web app and the voice agent.
 *
 * Scope, honestly: greetings, the voice menu, and the balance sentence are
 * localised for English, Nigerian Pidgin, Hausa, Yoruba and Igbo. Complex
 * flows (promise capture, statements, receipt details) fall back to English
 * with a polite note in the chosen language. Full localisation is roadmap.
 * Phrases are basic and respectful; amounts stay in English words because
 * that is how they are most reliably understood over a phone line today.
 */

export const LANGUAGES = [
  { code: "en", label: "English", dtmf: "1" },
  { code: "pcm", label: "Pidgin", dtmf: "2" },
  { code: "ha", label: "Hausa", dtmf: "3" },
  { code: "yo", label: "Yoruba", dtmf: "4" },
  { code: "ig", label: "Igbo", dtmf: "5" },
];

export const LANGUAGE_CODES = LANGUAGES.map((l) => l.code);

export function isLanguage(code) {
  return LANGUAGE_CODES.includes(code);
}

/** Language from a DTMF digit ("1".."5") or a spoken language name. */
export function parseLanguageChoice(speech, digits) {
  const d = String(digits || "").trim();
  const byDigit = LANGUAGES.find((l) => l.dtmf === d);
  if (byDigit) return byDigit.code;
  const said = String(speech || "").toLowerCase();
  if (!said.trim()) return null;
  if (/\bpidgin\b|how far|wetin|na so/.test(said)) return "pcm";
  if (/\bhausa\b|sannu|barka/.test(said)) return "ha";
  if (/\byoruba\b|kaabo|e kaabo|bawo/.test(said)) return "yo";
  if (/\bigbo\b|nnoo|ndeewo|daalu/.test(said)) return "ig";
  if (/\benglish\b/.test(said)) return "en";
  return null;
}

const STRINGS = {
  en: {
    welcome: "Welcome to OweBook — the credit book both sides can trust.",
    greeting: (name, business) =>
      `Welcome to OweBook, ${name}. This is the credit book for ${business}.`,
    menu:
      "Say balance, or press 1, to hear how much you owe. " +
      "Say payment promise, or press 2, to tell us when you will pay. " +
      "Say statement, or press 3, to hear your last three transactions. " +
      "Say verify receipt, or press 4, to check a payment receipt code.",
    balance: (name, business, amountWords) =>
      `${name}, your balance with ${business} is ${amountWords}.`,
    settled: (name) =>
      `${name}, you have cleared your account. Your balance is zero naira. Thank you.`,
    fallbackNote: "",
    goodbye: "Thank you for calling OweBook. Goodbye.",
  },
  pcm: {
    welcome: "How far? Na OweBook be this — the credit book wey both sides fit trust.",
    greeting: (name, business) =>
      `How far, ${name}? Na OweBook be this, the credit book for ${business}.`,
    menu:
      "Talk balance, or press 1, make you hear how much you dey owe. " +
      "Talk payment promise, or press 2, tell us when you go pay. " +
      "Talk statement, or press 3, hear your last three transactions. " +
      "Talk verify receipt, or press 4, check your payment receipt code.",
    balance: (name, business, amountWords) =>
      `${name}, na ${amountWords} you still dey owe ${business}.`,
    settled: (name) =>
      `${name}, you don clear your account finish. Na zero naira remain. Thank you well-well.`,
    fallbackNote: "",
    goodbye: "Thank you as you call OweBook. Bye-bye.",
  },
  ha: {
    welcome: "Barka da zuwa OweBook — littafin bashi da kowa zai iya amincewa da shi.",
    greeting: (name, business) =>
      `Barka da zuwa OweBook, ${name}. Wannan shi ne littafin bashin ${business}.`,
    menu:
      "Ka ce balance, ko ka danna 1, don jin abin da kake bi. " +
      "Ka danna 2 don alkawarin biyan kudi. " +
      "Ka danna 3 don jin mu'amalolinka na karshe uku. " +
      "Ka danna 4 don duba lambar rasit din biyan kudi.",
    balance: (name, business, amountWords) =>
      `${name}, abin da kake bin ${business} shi ne ${amountWords}.`,
    settled: (name) =>
      `${name}, ka gama biyan bashinka. Babu abin da ya rage. Na gode.`,
    fallbackNote: "Za mu ci gaba da Turanci. ",
    goodbye: "Na gode da kiran OweBook. Sai an jima.",
  },
  yo: {
    welcome: "Ẹ káàbọ̀ sí OweBook — ìwé gbèsè tí ẹ̀gbẹ́ méjèèjì lè gbẹ́kẹ̀lé.",
    greeting: (name, business) =>
      `Ẹ káàbọ̀ sí OweBook, ${name}. Èyí ni ìwé gbèsè ${business}.`,
    menu:
      "Sọ balance, tàbí tẹ 1, láti gbọ́ iye tí o jẹ. " +
      "Tẹ 2 fún ìlérí sísan owó. " +
      "Tẹ 3 láti gbọ́ ìdúnàádúrà mẹ́ta tó kẹ́yìn. " +
      "Tẹ 4 láti ṣàyẹ̀wò kóòdù ìwé ẹ̀rí ìsanwó rẹ.",
    balance: (name, business, amountWords) =>
      `${name}, iye tí o jẹ ${business} ni ${amountWords}.`,
    settled: (name) =>
      `${name}, o ti san gbèsè rẹ tán. Kò sí ohun tó kù. Ẹ ṣéun.`,
    fallbackNote: "A ó tẹ̀síwájú ní èdè Gẹ̀ẹ́sì. ",
    goodbye: "Ẹ ṣéun fún pípe OweBook. Ó dàbọ̀.",
  },
  ig: {
    welcome: "Nnọọ na OweBook — akwụkwọ ụgwọ nke akụkụ abụọ ahụ nwere ike ịtụkwasị obi.",
    greeting: (name, business) =>
      `Nnọọ na OweBook, ${name}. Nke a bụ akwụkwọ ụgwọ ${business}.`,
    menu:
      "Kwuo balance, ma ọ bụ pịa 1, ka ị nụ ego ị ji. " +
      "Pịa 2 maka nkwa ịkwụ ụgwọ. " +
      "Pịa 3 ka ị nụ azụmahịa atọ ikpeazụ gị. " +
      "Pịa 4 ka ị lelee koodu nnata ịkwụ ụgwọ gị.",
    balance: (name, business, amountWords) =>
      `${name}, ego ị ji ${business} bụ ${amountWords}.`,
    settled: (name) =>
      `${name}, ị kwụchala ụgwọ gị. Ọ dịghị ihe fọdụrụ. Daalụ.`,
    fallbackNote: "Anyị ga-aga n'ihu n'asụsụ Bekee. ",
    goodbye: "Daalụ maka ịkpọ OweBook. Ka ọ dị.",
  },
};

/** Strings for a language, falling back to English for unknown codes. */
export function stringsFor(code) {
  return STRINGS[isLanguage(code) ? code : "en"];
}

export function welcomeLine(code) {
  return stringsFor(code).welcome;
}

/** The opening language-choice prompt, spoken in English + each greeting. */
export const LANGUAGE_PROMPT =
  "Welcome to OweBook. Choose your language. " +
  "Press 1 for English. Press 2 for Pidgin. Press 3 for Hausa. " +
  "Press 4 for Yoruba. Press 5 for Igbo. " +
  "Or just say the language name.";
