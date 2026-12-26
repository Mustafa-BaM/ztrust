// Privacy policy and terms of service, English and Arabic. Other languages link to the English pages.
// DRAFT FOR LEGAL REVIEW: a lawyer in the operator's country must read both before they are relied on.
// {operator}, {country} and {email} come from site/legal.config.mjs; the pages are not built while any of them is empty.
// Every statement of fact here must stay true of the product: change the text when the product changes.

export const UPDATED = '2026-12-24'

export default {
  en: {
    labels: { privacy: 'Privacy policy', terms: 'Terms of service', updated: 'Last updated', back: 'Back to the home page' },
    privacy: {
      title: 'Privacy policy',
      intro: 'This policy explains what information Z Trust keeps, why, and what you can do about it. Z Trust is run by {operator} ("we").',
      sections: [
        ['Two kinds of information', [
          'Your account. When you open an account or are added as staff, we keep your e-mail address, the name you choose, your role and permissions, and your password and PIN in a protected form that we cannot read.',
          'Your business records. Everything you and your staff enter while using Z Trust: products, prices, stock, sales, receipts, customers (name, phone, e-mail, address, birthday, notes), suppliers, employees (pay, leave, advances, document expiry dates), attendance, and the accounts. These records belong to your business. We keep and process them only to run the service for you.',
        ]],
        ['If you are a customer of a business that uses Z Trust', [
          'When you book, order or buy from a business that uses Z Trust, the details you give (for example your name and phone number) go to that business. The business decides how they are used. To see, correct or delete them, contact that business first; we help the business answer you.',
        ]],
        ['What we use information for', [
          'To run the service: signing you in, showing your records, printing receipts, producing reports.',
          'To keep the service safe: every business is kept apart from every other one, and sensitive actions are written to an audit log inside the business.',
          'To bill you for a paid package and to send you notices about your account or the service.',
          'We do not sell your information, and we do not use it for advertising.',
        ]],
        ['Technical information', [
          'When the app meets a fault, it sends us a short report: the fault message, the screen it happened on, the app version, the language, the type of browser and, when you are signed in, the identifiers of your account and your business. E-mail addresses, long numbers and sign-in tokens are blanked on your device before the report is sent. Reports are deleted after 60 days.',
          'The companies that host the service keep ordinary server logs, which include internet addresses (IP), for security and fault-finding.',
        ]],
        ['What is kept on your device', [
          'The app keeps on your device what it needs to work: that you are signed in, your language and display choices, a copy of your catalogue, and sales made while offline until they are sent. We use no advertising cookies and no visitor tracking on the app or on this website.',
          'The app and this website load their fonts from Google Fonts, so your browser contacts Google when it opens them.',
          'When you choose a new password, the app asks haveibeenpwned.com whether it is in public lists of leaked passwords. Only the first 5 of the 40 characters of a fingerprint of the password are sent, never the password.',
        ]],
        ['Who else handles the information', [
          'We use service providers to run Z Trust: Supabase (database, sign-in and file storage) and Cloudflare (delivery of the app and this website). They act on our instructions. Backup copies, when taken, are encrypted.',
          'When online payment is connected, your card details go straight to the payment company. We do not see or keep card numbers.',
          'We give information to the authorities only when the law requires it.',
        ]],
        ['How long we keep it', [
          'We keep your account and your business records for as long as your account is open. When you close it, you can ask us to delete your records; we then delete them, except what the law requires us to keep.',
        ]],
        ['Security', [
          'Connections to Z Trust are encrypted. Each business can reach only its own records, and inside a business each person sees only what their role allows. No system can be made perfectly safe; if we learn of a breach that affects your records, we will tell you without delay.',
        ]],
        ['Your choices', [
          'You can see and correct your records in the app at any time, and export your reports. You can ask us for a copy of your records, to correct them, or to delete them. Staff of a business should ask the owner of that business first.',
        ]],
        ['Children', ['Z Trust is a tool for businesses. It is not meant for children, and we do not knowingly keep their information.']],
        ['Changes', ['When we change this policy we post the new text here with a new date. If the change is important we also tell account owners in the app or by e-mail.']],
        ['Contact', ['Questions and requests about privacy: {email}.']],
      ],
    },
    terms: {
      title: 'Terms of service',
      intro: 'These terms are the agreement between you and {operator} ("we") for the use of Z Trust. By opening an account you accept them. If you open the account for a business, you accept them for that business.',
      sections: [
        ['The service', [
          'Z Trust is software for selling and running a business: point of sale, stock, customers, staff, reports and accounts. It is offered in packages, described with their prices and limits on the pricing page. A new account starts with a 14-day free trial of the paid features and then continues on the Free package unless you choose a paid one.',
        ]],
        ['Your account', [
          'Give correct information when you sign up. Keep your password and PINs to yourself. You are responsible for what is done under your account and by the staff you add to it. Tell us at once if you think someone else is using your account.',
        ]],
        ['Fees', [
          'Paid packages are charged in advance, monthly or yearly, at the prices shown on the pricing page in US dollars. Taxes, where they apply, are added. You can move to another package or back to Free at any time; a change takes effect once payment is confirmed. Fees already paid are not refunded, except where the law requires it.',
          'We may change prices. We tell account owners at least 30 days before a new price applies to them.',
          'If a paid package is not renewed, the account moves to the Free package and its limits. Your records stay.',
        ]],
        ['Your records', [
          'The records you enter are yours. You allow us to store and process them only to provide the service to you. How we handle them is described in the privacy policy. You are responsible for having the right to enter the information about your customers, suppliers and staff.',
        ]],
        ['Your responsibilities', [
          'You are responsible for your prices, your tax rates, your invoices and your accounts, and for following the law that applies to your business, including tax and invoicing rules. The tax rates and settings that Z Trust suggests are starting points: check them. Reports and accounts produced by Z Trust are not professional accounting, tax or legal advice.',
          'Keep your own copies of important reports and documents.',
        ]],
        ['Fair use', [
          'Do not use Z Trust for anything unlawful, to harm others, to send unwanted messages, to try to reach records that are not yours, to disturb the service, or to resell it without our written agreement.',
        ]],
        ['Availability', [
          'We work to keep Z Trust available and safe, but we do not promise that it will never be interrupted or free of faults. We may carry out maintenance, and we may change or remove features; we give notice of changes that matter.',
        ]],
        ['Other companies\' services', [
          'Some features rely on other companies (for example payment, delivery platforms or messaging). Their own terms apply to their services, and we are not responsible for them.',
        ]],
        ['Ending the agreement', [
          'You can stop using Z Trust and close your account at any time. We may suspend or close an account that breaks these terms, that is used unlawfully, or whose fees remain unpaid, after giving notice where that is reasonable. On request made within 30 days after closing, we give you a copy of your records.',
        ]],
        ['Our liability', [
          'Z Trust is provided as it is. To the extent the law allows, we are not liable for lost profit, lost revenue, lost data or indirect loss, and our total liability to you is limited to the fees you paid us in the 12 months before the claim. Nothing in these terms limits liability that the law does not allow to be limited.',
        ]],
        ['Changes to these terms', [
          'We may change these terms. We post the new text here with a new date and tell account owners at least 30 days before an important change applies. If you keep using Z Trust after that date, you accept the new terms.',
        ]],
        ['Law and disputes', ['These terms are governed by the laws of {country}, and its courts have jurisdiction over disputes about them.']],
        ['Contact', ['{operator} · {email}']],
      ],
    },
  },
  ar: {
    labels: { privacy: 'سياسة الخصوصية', terms: 'شروط الخدمة', updated: 'آخر تحديث', back: 'العودة إلى الصفحة الرئيسية' },
    privacy: {
      title: 'سياسة الخصوصية',
      intro: 'توضّح هذه السياسة ما المعلومات التي يحتفظ بها «زد ترست»، ولماذا، وما الذي يمكنك فعله بشأنها. يدير «زد ترست» {operator} («نحن»).',
      sections: [
        ['نوعان من المعلومات', [
          'حسابك. عند فتح حساب أو إضافتك موظفاً، نحتفظ ببريدك الإلكتروني، والاسم الذي تختاره، ودورك وصلاحياتك، وكلمة المرور والرمز السري بصيغة محمية لا نستطيع قراءتها.',
          'سجلات نشاطك. كل ما تدخله أنت وموظفوك أثناء استخدام «زد ترست»: الأصناف، والأسعار، والمخزون، والمبيعات، والإيصالات، والعملاء (الاسم، الهاتف، البريد، العنوان، تاريخ الميلاد، الملاحظات)، والموردون، والموظفون (الرواتب، الإجازات، السلف، تواريخ انتهاء الوثائق)، والحضور، والحسابات. هذه السجلات ملك لنشاطك، ونحتفظ بها ونعالجها فقط لتشغيل الخدمة لك.',
        ]],
        ['إذا كنت عميلاً لنشاط يستخدم «زد ترست»', [
          'عندما تحجز أو تطلب أو تشتري من نشاط يستخدم «زد ترست»، تذهب البيانات التي تقدّمها (مثل اسمك ورقم هاتفك) إلى ذلك النشاط، وهو الذي يقرر كيف تُستخدم. للاطلاع عليها أو تصحيحها أو حذفها، تواصل مع ذلك النشاط أولاً؛ ونحن نساعده على الرد عليك.',
        ]],
        ['فيمَ نستخدم المعلومات', [
          'لتشغيل الخدمة: تسجيل دخولك، وعرض سجلاتك، وطباعة الإيصالات، وإعداد التقارير.',
          'لحماية الخدمة: كل نشاط معزول عن غيره، والعمليات الحساسة تُسجَّل في سجل تدقيق داخل النشاط.',
          'لتحصيل رسوم الباقة المدفوعة، وإرسال الإشعارات الخاصة بحسابك أو بالخدمة.',
          'لا نبيع معلوماتك، ولا نستخدمها في الإعلانات.',
        ]],
        ['المعلومات التقنية', [
          'عند حدوث عطل في التطبيق، يرسل إلينا تقريراً قصيراً: رسالة العطل، والشاشة التي حدث فيها، وإصدار التطبيق، واللغة، ونوع المتصفح، ومعرّف حسابك ومعرّف نشاطك إذا كنت مسجّل الدخول. تُحجب عناوين البريد والأرقام الطويلة ورموز الدخول على جهازك قبل إرسال التقرير. تُحذف التقارير بعد 60 يوماً.',
          'الشركات التي تستضيف الخدمة تحتفظ بسجلات الخوادم المعتادة، وفيها عناوين الإنترنت (IP)، لأغراض الأمان وتتبّع الأعطال.',
        ]],
        ['ما يُحفظ على جهازك', [
          'يحفظ التطبيق على جهازك ما يحتاجه ليعمل: أنك مسجّل الدخول، واختياراتك للغة والعرض، ونسخة من قائمة أصنافك، والمبيعات التي تمت بلا إنترنت إلى أن تُرسَل. لا نستخدم ملفات ارتباط إعلانية ولا تتبّعاً للزوار، لا في التطبيق ولا في هذا الموقع.',
          'يحمّل التطبيق وهذا الموقع خطوطهما من Google Fonts، فيتصل متصفحك بـGoogle عند فتحهما.',
          'عند اختيار كلمة مرور جديدة، يسأل التطبيق موقع haveibeenpwned.com هل هي ضمن قوائم عامة لكلمات مرور مسرّبة. يُرسل أول 5 خانات فقط من 40 خانة من بصمة كلمة المرور، ولا تُرسل كلمة المرور نفسها أبداً.',
        ]],
        ['من يعالج المعلومات غيرنا', [
          'نستعين بمزوّدي خدمات لتشغيل «زد ترست»: Supabase (قاعدة البيانات وتسجيل الدخول وتخزين الملفات) وCloudflare (إيصال التطبيق وهذا الموقع). يعملون وفق تعليماتنا. النسخ الاحتياطية، عند أخذها، تكون مشفّرة.',
          'عند ربط الدفع الإلكتروني، تذهب بيانات بطاقتك مباشرة إلى شركة الدفع. نحن لا نرى أرقام البطاقات ولا نحتفظ بها.',
          'لا نقدّم المعلومات للجهات الرسمية إلا إذا ألزمنا القانون بذلك.',
        ]],
        ['مدة الاحتفاظ', [
          'نحتفظ بحسابك وسجلات نشاطك ما دام حسابك مفتوحاً. عند إغلاقه يمكنك أن تطلب حذف سجلاتك، فنحذفها، إلا ما يُلزمنا القانون بالاحتفاظ به.',
        ]],
        ['الأمان', [
          'الاتصال بـ«زد ترست» مشفّر. كل نشاط يصل إلى سجلاته فقط، وداخل النشاط يرى كل شخص ما يسمح به دوره. لا يمكن جعل أي نظام آمناً تماماً؛ وإذا علمنا باختراق يمسّ سجلاتك أبلغناك دون تأخير.',
        ]],
        ['خياراتك', [
          'يمكنك الاطلاع على سجلاتك وتصحيحها في التطبيق في أي وقت، وتصدير تقاريرك. ويمكنك أن تطلب منا نسخة من سجلاتك، أو تصحيحها، أو حذفها. موظفو النشاط يطلبون ذلك من صاحب النشاط أولاً.',
        ]],
        ['الأطفال', ['«زد ترست» أداة للأنشطة التجارية، وليس موجّهاً للأطفال، ولا نحتفظ بمعلوماتهم عن علم.']],
        ['التغييرات', ['عند تغيير هذه السياسة ننشر النص الجديد هنا بتاريخ جديد. وإذا كان التغيير مهماً أبلغنا أصحاب الحسابات داخل التطبيق أو بالبريد الإلكتروني.']],
        ['التواصل', ['للأسئلة والطلبات المتعلقة بالخصوصية: {email}.']],
      ],
    },
    terms: {
      title: 'شروط الخدمة',
      intro: 'هذه الشروط هي الاتفاق بينك وبين {operator} («نحن») على استخدام «زد ترست». بفتحك حساباً تكون قد قبلتها. وإذا فتحت الحساب لنشاط تجاري فأنت تقبلها عن ذلك النشاط.',
      sections: [
        ['الخدمة', [
          '«زد ترست» برنامج للبيع وإدارة النشاط: نقطة بيع، ومخزون، وعملاء، وموظفون، وتقارير، وحسابات. يُقدَّم في باقات موضّحة بأسعارها وحدودها في صفحة الأسعار. يبدأ الحساب الجديد بتجربة مجانية للمزايا المدفوعة مدتها 14 يوماً، ثم يستمر على الباقة المجانية ما لم تختر باقة مدفوعة.',
        ]],
        ['حسابك', [
          'قدّم معلومات صحيحة عند التسجيل. احتفظ بكلمة المرور والرموز السرية لنفسك. أنت مسؤول عمّا يجري بحسابك وعمّا يفعله الموظفون الذين تضيفهم. أبلغنا فوراً إذا ظننت أن غيرك يستخدم حسابك.',
        ]],
        ['الرسوم', [
          'تُحصَّل رسوم الباقات المدفوعة مقدّماً، شهرياً أو سنوياً، بالأسعار المعروضة في صفحة الأسعار بالدولار الأمريكي. تُضاف الضرائب حيث تنطبق. يمكنك الانتقال إلى باقة أخرى أو العودة إلى المجانية في أي وقت، ويسري التغيير بعد تأكيد الدفع. الرسوم المدفوعة لا تُستردّ، إلا إذا أوجب القانون ذلك.',
          'قد نغيّر الأسعار، ونبلغ أصحاب الحسابات قبل 30 يوماً على الأقل من سريان السعر الجديد عليهم.',
          'إذا لم تُجدَّد الباقة المدفوعة انتقل الحساب إلى الباقة المجانية وحدودها، وتبقى سجلاتك.',
        ]],
        ['سجلاتك', [
          'السجلات التي تدخلها ملك لك. وتأذن لنا بحفظها ومعالجتها لتقديم الخدمة لك فقط. طريقة تعاملنا معها مبيّنة في سياسة الخصوصية. وأنت مسؤول عن أن يكون لك الحق في إدخال معلومات عملائك ومورديك وموظفيك.',
        ]],
        ['مسؤولياتك', [
          'أنت مسؤول عن أسعارك، ونسب الضريبة، وفواتيرك، وحساباتك، وعن الالتزام بالقانون الساري على نشاطك، ومنه أنظمة الضرائب والفوترة. نسب الضريبة والإعدادات التي يقترحها «زد ترست» نقطة بداية فقط: راجعها. والتقارير والحسابات التي يصدرها «زد ترست» ليست استشارة محاسبية أو ضريبية أو قانونية.',
          'احتفظ بنسخك الخاصة من التقارير والمستندات المهمة.',
        ]],
        ['الاستخدام المقبول', [
          'لا تستخدم «زد ترست» في أي شيء مخالف للقانون، أو لإيذاء الآخرين، أو لإرسال رسائل غير مرغوبة، أو لمحاولة الوصول إلى سجلات ليست لك، أو لتعطيل الخدمة، أو لإعادة بيعها دون موافقة مكتوبة منا.',
        ]],
        ['توفّر الخدمة', [
          'نعمل على أن يبقى «زد ترست» متاحاً وآمناً، لكننا لا نتعهد بأنه لن ينقطع أبداً أو أنه خالٍ من الأعطال. قد نجري صيانة، وقد نغيّر مزايا أو نزيلها؛ ونبلغ عن التغييرات المهمة.',
        ]],
        ['خدمات الشركات الأخرى', [
          'بعض المزايا تعتمد على شركات أخرى (مثل الدفع، ومنصات التوصيل، والرسائل). تسري على خدماتها شروطها الخاصة، ولسنا مسؤولين عنها.',
        ]],
        ['إنهاء الاتفاق', [
          'يمكنك التوقف عن استخدام «زد ترست» وإغلاق حسابك في أي وقت. ويجوز لنا إيقاف أو إغلاق الحساب الذي يخالف هذه الشروط، أو يُستخدم استخداماً غير قانوني، أو تبقى رسومه غير مدفوعة، بعد إشعار حيثما كان ذلك معقولاً. وإذا طلبت خلال 30 يوماً من الإغلاق، سلّمناك نسخة من سجلاتك.',
        ]],
        ['مسؤوليتنا', [
          'يُقدَّم «زد ترست» كما هو. وفي الحدود التي يسمح بها القانون، لا نتحمل مسؤولية الأرباح أو الإيرادات أو البيانات المفقودة ولا الخسائر غير المباشرة، وتقتصر مسؤوليتنا الإجمالية تجاهك على الرسوم التي دفعتها لنا في الاثني عشر شهراً السابقة للمطالبة. ولا يحدّ شيء في هذه الشروط من مسؤولية لا يجيز القانون تحديدها.',
        ]],
        ['تغيير هذه الشروط', [
          'قد نغيّر هذه الشروط. ننشر النص الجديد هنا بتاريخ جديد، ونبلغ أصحاب الحسابات قبل 30 يوماً على الأقل من سريان أي تغيير مهم. استمرارك في استخدام «زد ترست» بعد ذلك التاريخ قبول للشروط الجديدة.',
        ]],
        ['القانون والنزاعات', ['تخضع هذه الشروط لقوانين {country}، وتختص محاكمها بالنظر في النزاعات المتعلقة بها.']],
        ['التواصل', ['{operator} · {email}']],
      ],
    },
  },
}
