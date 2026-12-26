// Message templates for the four customer languages: English, Hinglish, Hindi, Tamil.
// No template ever promises a refund, discount or free delivery.

export const LANGS = ['en', 'hinglish', 'hi', 'ta'];

const WEEKDAYS = {
  en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
  hinglish: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
  hi: ['रविवार', 'सोमवार', 'मंगलवार', 'बुधवार', 'गुरुवार', 'शुक्रवार', 'शनिवार'],
  ta: ['ஞாயிறு', 'திங்கள்', 'செவ்வாய்', 'புதன்', 'வியாழன்', 'வெள்ளி', 'சனி'],
};
const MONTHS = {
  en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
  hinglish: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
  hi: ['जनवरी', 'फ़रवरी', 'मार्च', 'अप्रैल', 'मई', 'जून', 'जुलाई', 'अगस्त', 'सितंबर', 'अक्टूबर', 'नवंबर', 'दिसंबर'],
  ta: ['ஜனவரி', 'பிப்ரவரி', 'மார்ச்', 'ஏப்ரல்', 'மே', 'ஜூன்', 'ஜூலை', 'ஆகஸ்ட்', 'செப்டம்பர்', 'அக்டோபர்', 'நவம்பர்', 'டிசம்பர்'],
};
const SLOT_WORDS = {
  en: { morning: 'morning', afternoon: 'afternoon', evening: 'evening' },
  hinglish: { morning: 'subah', afternoon: 'dopahar', evening: 'shaam' },
  hi: { morning: 'सुबह', afternoon: 'दोपहर', evening: 'शाम' },
  ta: { morning: 'காலை', afternoon: 'மதியம்', evening: 'மாலை' },
};
const SLOT_TIME = {
  en: { morning: '10am-1pm', afternoon: '1pm-4pm', evening: '4pm-7pm' },
  hinglish: { morning: '10am-1pm', afternoon: '1pm-4pm', evening: '4pm-7pm' },
  hi: { morning: '10am-1pm', afternoon: '1pm-4pm', evening: '4pm-7pm' },
  ta: { morning: '10am-1pm', afternoon: '1pm-4pm', evening: '4pm-7pm' },
};

function pick(lang, map) {
  return map[lang] || map.en;
}

export function slotWord(lang, slot) {
  return pick(lang, SLOT_WORDS)[slot] || slot;
}

export function slotTime(lang, slot) {
  return pick(lang, SLOT_TIME)[slot] || '';
}

export function dateLabel(iso, lang) {
  const [y, m, d] = String(iso).split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const wd = pick(lang, WEEKDAYS)[dow];
  const mo = pick(lang, MONTHS)[m - 1];
  if (lang === 'hi') return `${wd}, ${d} ${mo} ${y}`;
  if (lang === 'ta') return `${wd}, ${d} ${mo} ${y}`;
  return `${wd}, ${d} ${mo} ${y}`;
}

// ---------- Start of conversation (first outbound message) ----------
const START = {
  en: {
    CUSTOMER_NOT_REACHABLE:
      'Hi, this is the delivery team. Your order could not be delivered because you were not reachable. Would you like us to try again? You can pick tomorrow or day after tomorrow, and a slot: morning, afternoon or evening.',
    FUTURE_DELIVERY_REQUESTED:
      'Hi, this is the delivery team. You asked for delivery on a later day. Please tell us the day (tomorrow or day after tomorrow) and a slot: morning, afternoon or evening.',
    ADDRESS_ISSUE:
      'Hi, this is the delivery team. Your address needs a fix before we can deliver. Please share: house or flat number, street and area, a nearby landmark, and the 6-digit pincode.',
    COD_NOT_READY:
      'Hi, this is the delivery team. The delivery failed because cash was not ready. You can pay online instead and we will send a payment link. Do you want to switch to online payment?',
    CUSTOMER_REFUSED:
      'Hi, this is the delivery team. The delivery was refused. Do you want us to try again, or should we return the order? If it was a mistake, tell us a day and a slot.',
  },
  hinglish: {
    CUSTOMER_NOT_REACHABLE:
      'Namaste, delivery team se bol rahe hain. Aap tak order deliver nahi ho paya kyunki aap available nahi the. Kya hum dobara try karein? Kal ya parso, aur slot batayein: subah, dopahar ya shaam.',
    FUTURE_DELIVERY_REQUESTED:
      'Namaste, delivery team se. Aapne baad mein delivery maangi thi. Kaunsa din (kal ya parso) aur kaunsa slot (subah, dopahar ya shaam) theek hai?',
    ADDRESS_ISSUE:
      'Namaste, address mein thodi kami hai. Kripya poora address bhejein: ghar ya flat number, building aur area, paas ka landmark, aur 6 digit ka pincode.',
    COD_NOT_READY:
      'Namaste, cash na hone ki wajah se delivery nahi hui. Aap online payment kar sakte hain, hum link bhej denge. Kya aap online pay karna chahenge?',
    CUSTOMER_REFUSED:
      'Namaste, delivery refuse hui thi. Kya hum dobara try karein ya order wapas le jaayein? Agar galti se hua tha, toh din aur slot batayein.',
  },
  hi: {
    CUSTOMER_NOT_REACHABLE:
      'नमस्ते, यह डिलीवरी टीम है। आप तक ऑर्डर नहीं पहुँच सका क्योंकि आप उपलब्ध नहीं थे। क्या हम दोबारा कोशिश करें? कल या परसों, और समय बताइए: सुबह, दोपहर या शाम।',
    FUTURE_DELIVERY_REQUESTED:
      'नमस्ते, यह डिलीवरी टीम है। आपने बाद में डिलीवरी मांगी थी। कृपया दिन (कल या परसों) और समय (सुबह, दोपहर या शाम) बताइए।',
    ADDRESS_ISSUE:
      'नमस्ते, पते में सुधार चाहिए। कृपया पूरा पता भेजें: मकान या फ्लैट नंबर, बिल्डिंग और इलाका, पास का लैंडमार्क, और 6 अंकों का पिनकोड।',
    COD_NOT_READY:
      'नमस्ते, नकद न होने से डिलीवरी नहीं हो सकी। आप ऑनलाइन भुगतान कर सकते हैं, हम लिंक भेज देंगे। क्या आप ऑनलाइन भुगतान करना चाहेंगे?',
    CUSTOMER_REFUSED:
      'नमस्ते, डिलीवरी अस्वीकार हुई थी। क्या हम दोबारा कोशिश करें या ऑर्डर वापस भेज दें? अगर गलती से हुआ था, तो दिन और समय बताइए।',
  },
  ta: {
    CUSTOMER_NOT_REACHABLE:
      'வணக்கம், இது டெலிவரி டீம். நீங்கள் இருக்கவில்லை என்பதால் ஆர்டர் டெலிவரி ஆகவில்லை. மீண்டும் முயற்சிக்கவா? நாளை அல்லது நாளை மறுநாள், மற்றும் நேரம் கூறுங்கள்: காலை, மதியம் அல்லது மாலை.',
    FUTURE_DELIVERY_REQUESTED:
      'வணக்கம், இது டெலிவரி டீம். நீங்கள் பிறகு டெலிவரி கேட்டிருந்தீர்கள். எந்த நாள் (நாளை அல்லது நாளை மறுநாள்) மற்றும் எந்த நேரம் (காலை, மதியம் அல்லது மாலை)?',
    ADDRESS_ISSUE:
      'வணக்கம், முகவரியில் சரிசெய்தல் தேவை. வீட்டு அல்லது பிளாட் எண், தெரு மற்றும் பகுதி, அருகில் உள்ள லேண்ட்மார்க், மற்றும் 6 இலக்க பின்கோடு அனுப்புங்கள்.',
    COD_NOT_READY:
      'வணக்கம், பணம் இல்லாததால் டெலிவரி ஆகவில்லை. ஆன்லைனில் செலுத்தலாம், பணம் செலுத்தும் லிங்க் அனுப்புகிறோம். ஆன்லைன் பணத்திற்கு மாற்ற வேண்டுமா?',
    CUSTOMER_REFUSED:
      'வணக்கம், டெலிவரி மறுக்கப்பட்டது. மீண்டும் முயற்சிக்கவா அல்லது ஆர்டரை திருப்பி அனுப்பவா? தவறுதலாக இருந்தால், நாள் மற்றும் நேரம் கூறுங்கள்.',
  },
};

export function startMessage(lang, reason) {
  const table = pick(lang, START);
  return table[reason] || table.CUSTOMER_NOT_REACHABLE;
}

// ---------- Clarifying question per reason ----------
const QUESTION = {
  en: {
    CUSTOMER_NOT_REACHABLE: 'Would you like us to try the delivery again? Tell us a day (tomorrow or day after tomorrow) and a slot (morning, afternoon or evening).',
    FUTURE_DELIVERY_REQUESTED: 'Which day (tomorrow or day after tomorrow) and slot (morning, afternoon or evening) should we schedule?',
    ADDRESS_ISSUE: 'Please share the corrected address: house or flat number, area, a nearby landmark, and the 6-digit pincode.',
    COD_NOT_READY: 'Would you like to pay online instead? Reply YES and we will send a payment link.',
    CUSTOMER_REFUSED: 'Do you want a re-attempt, or should we return the order?',
  },
  hinglish: {
    CUSTOMER_NOT_REACHABLE: 'Kya hum dobara delivery try karein? Din (kal ya parso) aur slot (subah, dopahar ya shaam) batayein.',
    FUTURE_DELIVERY_REQUESTED: 'Kaunsa din (kal ya parso) aur slot (subah, dopahar ya shaam) theek hai?',
    ADDRESS_ISSUE: 'Kripya sahi address bhejein: ghar ya flat number, area, paas ka landmark, aur 6 digit pincode.',
    COD_NOT_READY: 'Kya aap online payment karna chahenge? Haan likhein, hum link bhej denge.',
    CUSTOMER_REFUSED: 'Kya aap dobara delivery chahte hain, ya order wapas le jaayein?',
  },
  hi: {
    CUSTOMER_NOT_REACHABLE: 'क्या हम दोबारा डिलीवरी की कोशिश करें? दिन (कल या परसों) और समय (सुबह, दोपहर या शाम) बताइए।',
    FUTURE_DELIVERY_REQUESTED: 'कौन सा दिन (कल या परसों) और समय (सुबह, दोपहर या शाम) ठीक है?',
    ADDRESS_ISSUE: 'कृपया सही पता भेजें: मकान या फ्लैट नंबर, इलाका, पास का लैंडमार्क, और 6 अंकों का पिनकोड।',
    COD_NOT_READY: 'क्या आप ऑनलाइन भुगतान करना चाहेंगे? हाँ लिखें, हम लिंक भेज देंगे।',
    CUSTOMER_REFUSED: 'क्या आप दोबारा डिलीवरी चाहते हैं, या ऑर्डर वापस भेज दें?',
  },
  ta: {
    CUSTOMER_NOT_REACHABLE: 'மீண்டும் டெலிவரி முயற்சிக்கவா? நாள் (நாளை அல்லது நாளை மறுநாள்) மற்றும் நேரம் (காலை, மதியம் அல்லது மாலை) கூறுங்கள்.',
    FUTURE_DELIVERY_REQUESTED: 'எந்த நாள் (நாளை அல்லது நாளை மறுநாள்) மற்றும் நேரம் (காலை, மதியம் அல்லது மாலை) வேண்டும்?',
    ADDRESS_ISSUE: 'சரியான முகவரியை அனுப்புங்கள்: வீட்டு அல்லது பிளாட் எண், பகுதி, அருகில் உள்ள லேண்ட்மார்க், மற்றும் 6 இலக்க பின்கோடு.',
    COD_NOT_READY: 'ஆன்லைனில் செலுத்த விரும்புகிறீர்களா? ஆம் என்று பதிலளித்தால் லிங்க் அனுப்புகிறோம்.',
    CUSTOMER_REFUSED: 'மீண்டும் டெலிவரி வேண்டுமா, அல்லது ஆர்டரை திருப்பி அனுப்பவா?',
  },
};

export function clarifyQuestion(lang, reason) {
  const t = pick(lang, QUESTION);
  return t[reason] || t.CUSTOMER_NOT_REACHABLE;
}

// ---------- Confirmation prompts ----------
const ASK_CONFIRM = {
  en: {
    reattempt: (d) => `Please confirm: re-attempt on ${d.dateLabel}, ${d.slot} (${d.time}). Reply YES to confirm.`,
    address: (d) => `Please confirm the new address: ${d.line1}, landmark ${d.landmark}, pincode ${d.pincode}. Reply YES to confirm.`,
    prepaid: () => 'Please confirm: switch this order to online payment. We will send a payment link. Reply YES to confirm.',
    rto: () => 'Please confirm: cancel this delivery and return the order to the seller. Reply YES to confirm.',
  },
  hinglish: {
    reattempt: (d) => `Confirm karein: ${d.dateLabel}, ${d.slot} (${d.time}) par dobara delivery. Haan likhein confirm ke liye.`,
    address: (d) => `Confirm karein, naya address: ${d.line1}, landmark ${d.landmark}, pincode ${d.pincode}. Haan likhein confirm ke liye.`,
    prepaid: () => 'Confirm karein: is order ko online payment par shift karna hai. Hum payment link bhej denge. Haan likhein confirm ke liye.',
    rto: () => 'Confirm karein: delivery cancel karke order seller ko wapas bhej dein. Haan likhein confirm ke liye.',
  },
  hi: {
    reattempt: (d) => `कृपया पुष्टि करें: ${d.dateLabel}, ${d.slot} (${d.time}) को दोबारा डिलीवरी। पुष्टि के लिए 'हाँ' लिखें।`,
    address: (d) => `कृपया पुष्टि करें, नया पता: ${d.line1}, लैंडमार्क ${d.landmark}, पिनकोड ${d.pincode}। पुष्टि के लिए 'हाँ' लिखें।`,
    prepaid: () => "कृपया पुष्टि करें: इस ऑर्डर को ऑनलाइन भुगतान पर बदलना है। हम पेमेंट लिंक भेज देंगे। पुष्टि के लिए 'हाँ' लिखें।",
    rto: () => "कृपया पुष्टि करें: डिलीवरी रद्द करके ऑर्डर वापस भेज दें। पुष्टि के लिए 'हाँ' लिखें।",
  },
  ta: {
    reattempt: (d) => `உறுதிப்படுத்துங்கள்: ${d.dateLabel}, ${d.slot} (${d.time}) மீண்டும் டெலிவரி. உறுதிப்படுத்த 'ஆம்' என்று பதிலளிக்கவும்.`,
    address: (d) => `உறுதிப்படுத்துங்கள், புதிய முகவரி: ${d.line1}, லேண்ட்மார்க் ${d.landmark}, பின்கோடு ${d.pincode}. உறுதிப்படுத்த 'ஆம்' என்று பதிலளிக்கவும்.`,
    prepaid: () => "உறுதிப்படுத்துங்கள்: இந்த ஆர்டரை ஆன்லைன் பணத்திற்கு மாற்றுகிறோம். பணம் செலுத்தும் லிங்க் அனுப்புவோம். உறுதிப்படுத்த 'ஆம்' என்று பதிலளிக்கவும்.",
    rto: () => "உறுதிப்படுத்துங்கள்: டெலிவரியை ரத்து செய்து ஆர்டரை திருப்பி அனுப்புகிறோம். உறுதிப்படுத்த 'ஆம்' என்று பதிலளிக்கவும்.",
  },
};

// The address write-back op is called 'address_update' in the agent, but its
// prompt and confirmation texts are keyed as 'address'.
function confirmKey(op) {
  return op === 'address_update' ? 'address' : op;
}

export function askConfirm(lang, op, data) {
  const t = pick(lang, ASK_CONFIRM);
  const fn = t[confirmKey(op)] || t.rto;
  return fn(data || {});
}

// ---------- Confirmations after write-back ----------
const CONFIRMED = {
  en: {
    reattempt: (d) => `Confirmed. The re-attempt is scheduled for ${d.dateLabel}, ${d.slot} (${d.time}). Thank you.`,
    address: (d) => `Confirmed. Your address is updated: ${d.line1}, landmark ${d.landmark}, pincode ${d.pincode}. We will try the delivery again.`,
    prepaid: (d) => `Confirmed. This order is now switched to online payment.${d.link ? ` Pay here: ${d.link}` : ''} Thank you.`,
    rto: () => 'Confirmed. The order will be returned to the seller. Thank you for telling us.',
  },
  hinglish: {
    reattempt: (d) => `Confirm ho gaya. Dobara delivery ${d.dateLabel}, ${d.slot} (${d.time}) par scheduled hai. Dhanyavaad.`,
    address: (d) => `Confirm ho gaya. Aapka address update kar diya: ${d.line1}, landmark ${d.landmark}, pincode ${d.pincode}. Hum dobara delivery try karenge.`,
    prepaid: (d) => `Confirm ho gaya. Order ab online payment par hai.${d.link ? ` Yahan pay karein: ${d.link}` : ''} Dhanyavaad.`,
    rto: () => 'Confirm ho gaya. Order seller ko wapas bhej diya jaayega. Batane ke liye dhanyavaad.',
  },
  hi: {
    reattempt: (d) => `पुष्टि हो गई। दोबारा डिलीवरी ${d.dateLabel}, ${d.slot} (${d.time}) पर तय है। धन्यवाद।`,
    address: (d) => `पुष्टि हो गई। आपका पता अपडेट कर दिया: ${d.line1}, लैंडमार्क ${d.landmark}, पिनकोड ${d.pincode}। हम दोबारा डिलीवरी की कोशिश करेंगे।`,
    prepaid: (d) => `पुष्टि हो गई। ऑर्डर अब ऑनलाइन भुगतान पर है।${d.link ? ` यहाँ भुगतान करें: ${d.link}` : ''} धन्यवाद।`,
    rto: () => 'पुष्टि हो गई। ऑर्डर वापस भेज दिया जाएगा। बताने के लिए धन्यवाद।',
  },
  ta: {
    reattempt: (d) => `உறுதிப்படுத்தப்பட்டது. மீண்டும் டெலிவரி ${d.dateLabel}, ${d.slot} (${d.time}) திட்டமிடப்பட்டது. நன்றி.`,
    address: (d) => `உறுதிப்படுத்தப்பட்டது. உங்கள் முகவரி புதுப்பிக்கப்பட்டது: ${d.line1}, லேண்ட்மார்க் ${d.landmark}, பின்கோடு ${d.pincode}. மீண்டும் டெலிவரி முயற்சிக்கிறோம்.`,
    prepaid: (d) => `உறுதிப்படுத்தப்பட்டது. ஆர்டர் இப்போது ஆன்லைன் பணத்தில் உள்ளது.${d.link ? ` இங்கே செலுத்துங்கள்: ${d.link}` : ''} நன்றி.`,
    rto: () => 'உறுதிப்படுத்தப்பட்டது. ஆர்டர் திருப்பி அனுப்பப்படும். தெரிவித்ததற்கு நன்றி.',
  },
};

export function confirmedMessage(lang, op, data) {
  const t = pick(lang, CONFIRMED);
  const fn = t[confirmKey(op)] || t.rto;
  return fn(data || {});
}

// ---------- Other short replies ----------
const MISC = {
  invalidPincode: {
    en: (pin) => `Pincode ${pin} is not valid or not serviceable. `,
    hinglish: (pin) => `Pincode ${pin} sahi nahi hai ya wahan delivery nahi hoti. `,
    hi: (pin) => `पिनकोड ${pin} सही नहीं है या वहाँ डिलीवरी नहीं होती। `,
    ta: (pin) => `பின்கோடு ${pin} சரியில்லை அல்லது அங்கு டெலிவரி இல்லை. `,
  },
  askPincode: {
    en: 'Please send the correct 6-digit pincode.',
    hinglish: 'Kripya sahi 6 digit pincode bhejein.',
    hi: 'कृपया सही 6 अंकों का पिनकोड भेजें।',
    ta: 'சரியான 6 இலக்க பின்கோடு அனுப்புங்கள்.',
  },
  askDay: {
    en: 'Which day works for you: tomorrow or day after tomorrow?',
    hinglish: 'Kaunsa din theek hai: kal ya parso?',
    hi: 'कौन सा दिन ठीक है: कल या परसों?',
    ta: 'எந்த நாள் வேண்டும்: நாளை அல்லது நாளை மறுநாள்?',
  },
  askSlot: {
    en: 'Which slot works for you: morning, afternoon or evening?',
    hinglish: 'Kaunsa slot theek hai: subah, dopahar ya shaam?',
    hi: 'कौन सा समय ठीक है: सुबह, दोपहर या शाम?',
    ta: 'எந்த நேரம் வேண்டும்: காலை, மதியம் அல்லது மாலை?',
  },
  askDaySlot: {
    en: 'Please tell us the day (tomorrow or day after tomorrow) and the slot (morning, afternoon or evening).',
    hinglish: 'Din (kal ya parso) aur slot (subah, dopahar ya shaam) batayein.',
    hi: 'दिन (कल या परसों) और समय (सुबह, दोपहर या शाम) बताइए।',
    ta: 'நாள் (நாளை அல்லது நாளை மறுநாள்) மற்றும் நேரம் (காலை, மதியம் அல்லது மாலை) கூறுங்கள்.',
  },
  askLandmark: {
    en: 'Please add a nearby landmark for the address.',
    hinglish: 'Kripya address ke paas ka landmark batayein.',
    hi: 'कृपया पते के पास का लैंडमार्क बताएं।',
    ta: 'முகவரிக்கு அருகில் உள்ள லேண்ட்மார்க் கூறுங்கள்.',
  },
  askLine1: {
    en: 'Please send the full address: house or flat number, street and area, landmark, and 6-digit pincode.',
    hinglish: 'Kripya poora address bhejein: ghar ya flat number, street aur area, landmark, aur 6 digit pincode.',
    hi: 'कृपया पूरा पता भेजें: मकान या फ्लैट नंबर, गली और इलाका, लैंडमार्क, और 6 अंकों का पिनकोड।',
    ta: 'முழு முகவரி அனுப்புங்கள்: வீட்டு அல்லது பிளாட் எண், தெரு மற்றும் பகுதி, லேண்ட்மார்க், மற்றும் 6 இலக்க பின்கோடு.',
  },
  noPromise: {
    en: 'Sorry, we cannot offer discounts or refunds. We can schedule a re-attempt or return the order. Which do you prefer?',
    hinglish: 'Sorry, hum discount ya refund nahi de sakte. Hum dobara delivery try kar sakte hain ya order wapas le ja sakte hain. Aapko kya theek hai?',
    hi: 'क्षमा करें, हम छूट या रिफंड नहीं दे सकते। हम दोबारा डिलीवरी कर सकते हैं या ऑर्डर वापस भेज सकते हैं। आपको क्या चाहिए?',
    ta: 'மன்னிக்கவும், தள்ளுபடி அல்லது பணத்தைத் திருப்பித் தர முடியாது. மீண்டும் டெலிவரி செய்யலாம் அல்லது ஆர்டரை திருப்பி அனுப்பலாம். எது வேண்டும்?',
  },
  closePolite: {
    en: 'We understand. Sorry for the trouble. Our operations team will contact you if needed. We will not message you again on this chat.',
    hinglish: 'Hum samajhte hain. Pareshani ke liye sorry. Zarurat padne par hamari ops team aapse contact karegi. Hum is chat par dobara message nahi karenge.',
    hi: 'हम समझते हैं। परेशानी के लिए क्षमा करें। ज़रूरत पड़ने पर हमारी ऑप्स टीम आपसे संपर्क करेगी। हम इस चैट पर दोबारा संदेश नहीं भेजेंगे।',
    ta: 'புரிகிறது. சிரமத்திற்கு மன்னிக்கவும். தேவைப்பட்டால் எங்கள் ஆப்ஸ் டீம் தொடர்பு கொள்ளும். இந்த அரட்டையில் மீண்டும் செய்தி அனுப்ப மாட்டோம்.',
  },
  optOutConfirm: {
    en: 'You are opted out. We will not message you again.',
    hinglish: 'Aap opt out ho gaye hain. Hum aapko dobara message nahi karenge.',
    hi: 'आपने संदेश बंद कर दिए हैं। हम आपको दोबारा संदेश नहीं भेजेंगे।',
    ta: 'நீங்கள் விலகிவிட்டீர்கள். இனி நாங்கள் செய்தி அனுப்ப மாட்டோம்.',
  },
  redirect: {
    en: 'I can help only with your delivery. ',
    hinglish: 'Main sirf aapki delivery mein madad kar sakta hoon. ',
    hi: 'मैं सिर्फ़ आपकी डिलीवरी में मदद कर सकता हूँ। ',
    ta: 'நான் உங்கள் டெலிவரியில் மட்டுமே உதவ முடியும். ',
  },
  reminder: {
    en: 'Reminder: we are waiting for your reply about your delivery. ',
    hinglish: 'Reminder: hum aapki delivery ke baare mein aapke jawab ka intezaar kar rahe hain. ',
    hi: 'याद दिलाना: हम आपकी डिलीवरी के बारे में आपके जवाब का इंतज़ार कर रहे हैं। ',
    ta: 'நினைவூட்டல்: உங்கள் டெலிவரி பற்றிய பதிலுக்காக காத்திருக்கிறோம். ',
  },
  writeFailed: {
    en: 'Sorry, we could not save this update right now. Our operations team will confirm it with you shortly.',
    hinglish: 'Sorry, abhi yeh update save nahi ho paya. Hamari ops team thodi der mein confirm karegi.',
    hi: 'क्षमा करें, अभी यह अपडेट सेव नहीं हो सका। हमारी ऑप्स टीम जल्द ही पुष्टि करेगी।',
    ta: 'மன்னிக்கவும், இப்போது இதைப் பதிவு செய்ய முடியவில்லை. எங்கள் ஆப்ஸ் டீம் விரைவில் உறுதிப்படுத்தும்.',
  },
  pincodeCheckFailed: {
    en: 'We could not check the pincode right now. Please send it again in a moment.',
    hinglish: 'Abhi pincode check nahi ho paya. Thodi der mein dobara bhejein.',
    hi: 'अभी पिनकोड जाँचा नहीं जा सका। थोड़ी देर में दोबारा भेजें।',
    ta: 'இப்போது பின்கோடை சரிபார்க்க முடியவில்லை. சிறிது நேரத்தில் மீண்டும் அனுப்புங்கள்.',
  },
  actionNotAllowed: {
    en: 'Sorry, that option is not available for this order. Our operations team will help you.',
    hinglish: 'Sorry, is order ke liye yeh option available nahi hai. Hamari ops team aapki madad karegi.',
    hi: 'क्षमा करें, इस ऑर्डर के लिए यह विकल्प उपलब्ध नहीं है। हमारी ऑप्स टीम आपकी मदद करेगी।',
    ta: 'மன்னிக்கவும், இந்த ஆர்டருக்கு அந்த வாய்ப்பு இல்லை. எங்கள் ஆப்ஸ் டீம் உதவும்.',
  },
  alreadyResolved: {
    en: 'This request is already confirmed. Our team will contact you if needed.',
    hinglish: 'Yeh request confirm ho chuki hai. Zarurat padne par hamari team aapse contact karegi.',
    hi: 'यह अनुरोध पहले ही पुष्टि हो चुका है। ज़रूरत पड़ने पर हमारी टीम आपसे संपर्क करेगी।',
    ta: 'இந்த கோரிக்கை ஏற்கனவே உறுதிப்படுத்தப்பட்டது. தேவைப்பட்டால் எங்கள் டீம் தொடர்பு கொள்ளும்.',
  },
};

export function miscMessage(key, lang, arg) {
  const t = pick(lang, MISC[key]) || MISC[key].en;
  return typeof t === 'function' ? t(arg) : t;
}

export function redirectMessage(lang, reason) {
  return miscMessage('redirect', lang) + clarifyQuestion(lang, reason);
}

export function reminderMessage(lang, reason) {
  return miscMessage('reminder', lang) + clarifyQuestion(lang, reason);
}
