-- Z Trust · sample data per business type
-- demo_catalogs holds a starter catalog for each business profile (prices in USD, converted to the
-- tenant currency and rounded to friendly amounts). load_demo_data() is owner-only and runs once;
-- clear_demo_data() hides the sample items again without touching real records.

create table if not exists public.demo_catalogs (
  profile text primary key references public.business_profiles(key),
  data jsonb not null
);
alter table public.demo_catalogs enable row level security;   -- read only through the functions below

insert into public.demo_catalogs(profile, data)
select key, value from jsonb_each($json$
{"restaurant": [{"n": "Starters", "ar": "مقبلات", "items": [{"n": "Hummus", "ar": "حمص", "p": 4, "k": 1}, {"n": "Fattoush", "ar": "فتوش", "p": 4.5, "k": 1}, {"n": "Lentil soup", "ar": "شوربة عدس", "p": 3.5, "k": 1}, {"n": "Mutabbal", "ar": "متبل", "p": 4, "k": 1}]}, {"n": "Mains", "ar": "أطباق رئيسية", "items": [{"n": "Chicken machboos", "ar": "مجبوس دجاج", "p": 11, "k": 2}, {"n": "Lamb kabsa", "ar": "كبسة لحم", "p": 16, "k": 2}, {"n": "Mixed grill", "ar": "مشاوي مشكلة", "p": 18, "k": 2}, {"n": "Grilled hammour", "ar": "هامور مشوي", "p": 19, "k": 2}, {"n": "Shish tawook", "ar": "شيش طاووق", "p": 10, "k": 2}]}, {"n": "Desserts", "ar": "حلويات", "items": [{"n": "Kunafa", "ar": "كنافة", "p": 5, "k": 3}, {"n": "Umm Ali", "ar": "أم علي", "p": 4.5, "k": 3}]}, {"n": "Drinks", "ar": "مشروبات", "items": [{"n": "Fresh lemon mint", "ar": "ليمون نعناع", "p": 3}, {"n": "Soft drink", "ar": "مشروب غازي", "p": 1.5, "s": true}, {"n": "Water", "ar": "ماء", "p": 0.75, "s": true}, {"n": "Karak tea", "ar": "شاي كرك", "p": 1.25}]}], "cafe": [{"n": "Coffee", "ar": "قهوة", "items": [{"n": "Espresso", "ar": "إسبريسو", "p": 3}, {"n": "Cappuccino", "ar": "كابتشينو", "p": 4.25}, {"n": "Spanish latte", "ar": "سبانش لاتيه", "p": 5}, {"n": "Flat white", "ar": "فلات وايت", "p": 4.5}, {"n": "V60", "ar": "في 60", "p": 5.5}, {"n": "Arabic coffee", "ar": "قهوة عربية", "p": 3}]}, {"n": "Cold drinks", "ar": "مشروبات باردة", "items": [{"n": "Iced latte", "ar": "آيس لاتيه", "p": 5}, {"n": "Matcha latte", "ar": "ماتشا لاتيه", "p": 5.5}, {"n": "Fresh orange", "ar": "برتقال طازج", "p": 4.5}]}, {"n": "Bakery", "ar": "مخبوزات", "items": [{"n": "Croissant", "ar": "كرواسون", "p": 3, "s": true}, {"n": "Cinnamon roll", "ar": "سينابون", "p": 3.5, "s": true}, {"n": "Cheesecake slice", "ar": "تشيز كيك", "p": 5, "s": true}]}], "quick_service": [{"n": "Burgers", "ar": "برجر", "items": [{"n": "Classic burger", "ar": "برجر كلاسيك", "p": 6}, {"n": "Cheese burger", "ar": "تشيز برجر", "p": 7}, {"n": "Chicken burger", "ar": "برجر دجاج", "p": 6.5}, {"n": "Double smash", "ar": "دبل سماش", "p": 9}]}, {"n": "Sides", "ar": "أطباق جانبية", "items": [{"n": "Fries", "ar": "بطاطس", "p": 2.5}, {"n": "Cheesy fries", "ar": "بطاطس بالجبن", "p": 3.5}, {"n": "Onion rings", "ar": "حلقات بصل", "p": 3}]}, {"n": "Meals", "ar": "وجبات", "items": [{"n": "Burger meal", "ar": "وجبة برجر", "p": 9.5}, {"n": "Kids meal", "ar": "وجبة أطفال", "p": 6}]}, {"n": "Drinks", "ar": "مشروبات", "items": [{"n": "Soft drink", "ar": "مشروب غازي", "p": 1.5, "s": true}, {"n": "Milkshake", "ar": "ميلك شيك", "p": 4}, {"n": "Water", "ar": "ماء", "p": 0.75, "s": true}]}], "bakery": [{"n": "Bread", "ar": "خبز", "items": [{"n": "Baguette", "ar": "باغيت", "p": 1.5, "s": true}, {"n": "Sourdough loaf", "ar": "خبز ساوردو", "p": 5, "s": true}, {"n": "Arabic bread pack", "ar": "ربطة خبز عربي", "p": 1, "s": true}]}, {"n": "Pastries", "ar": "معجنات", "items": [{"n": "Zaatar manakish", "ar": "مناقيش زعتر", "p": 1.5}, {"n": "Cheese fatayer", "ar": "فطاير جبن", "p": 1.75}, {"n": "Spinach fatayer", "ar": "فطاير سبانخ", "p": 1.5}, {"n": "Croissant", "ar": "كرواسون", "p": 2, "s": true}]}, {"n": "Cakes", "ar": "كيك", "items": [{"n": "Chocolate cake", "ar": "كيكة شوكولاتة", "p": 28, "s": true}, {"n": "Date cake slice", "ar": "شريحة كيك تمر", "p": 3, "s": true}, {"n": "Cookies box", "ar": "علبة كوكيز", "p": 8, "s": true}]}], "grocery": [{"n": "Dairy", "ar": "ألبان", "items": [{"n": "Fresh milk 1L", "ar": "حليب طازج 1 لتر", "p": 1.5, "s": true}, {"n": "Laban 1L", "ar": "لبن 1 لتر", "p": 1.25, "s": true}, {"n": "Eggs 30", "ar": "بيض 30 حبة", "p": 5, "s": true}, {"n": "Cheddar cheese", "ar": "جبن شيدر", "p": 4, "s": true}]}, {"n": "Bakery", "ar": "مخبوزات", "items": [{"n": "Toast bread", "ar": "خبز توست", "p": 1.25, "s": true}, {"n": "Arabic bread", "ar": "خبز عربي", "p": 0.75, "s": true}]}, {"n": "Fruits & vegetables", "ar": "فواكه وخضار", "items": [{"n": "Tomatoes", "ar": "طماطم", "p": 1.5, "s": true, "u": "kg", "w": true}, {"n": "Bananas", "ar": "موز", "p": 1.75, "s": true, "u": "kg", "w": true}, {"n": "Cucumbers", "ar": "خيار", "p": 1.25, "s": true, "u": "kg", "w": true}, {"n": "Apples", "ar": "تفاح", "p": 2.5, "s": true, "u": "kg", "w": true}]}, {"n": "Pantry", "ar": "مواد غذائية", "items": [{"n": "Basmati rice 5kg", "ar": "أرز بسمتي 5 كجم", "p": 12, "s": true}, {"n": "Sugar 2kg", "ar": "سكر 2 كجم", "p": 3, "s": true}, {"n": "Olive oil 1L", "ar": "زيت زيتون 1 لتر", "p": 9, "s": true}, {"n": "Pasta 500g", "ar": "معكرونة 500 جم", "p": 1.25, "s": true}]}, {"n": "Beverages", "ar": "مشروبات", "items": [{"n": "Water 6 pack", "ar": "ماء 6 حبات", "p": 2, "s": true}, {"n": "Orange juice 1L", "ar": "عصير برتقال 1 لتر", "p": 2.5, "s": true}, {"n": "Soft drink can", "ar": "مشروب غازي علبة", "p": 0.75, "s": true}]}], "hypermarket": [{"n": "Dairy", "ar": "ألبان", "items": [{"n": "Fresh milk 1L", "ar": "حليب طازج 1 لتر", "p": 1.5, "s": true}, {"n": "Laban 1L", "ar": "لبن 1 لتر", "p": 1.25, "s": true}, {"n": "Eggs 30", "ar": "بيض 30 حبة", "p": 5, "s": true}, {"n": "Cheddar cheese", "ar": "جبن شيدر", "p": 4, "s": true}]}, {"n": "Bakery", "ar": "مخبوزات", "items": [{"n": "Toast bread", "ar": "خبز توست", "p": 1.25, "s": true}, {"n": "Arabic bread", "ar": "خبز عربي", "p": 0.75, "s": true}]}, {"n": "Fruits & vegetables", "ar": "فواكه وخضار", "items": [{"n": "Tomatoes", "ar": "طماطم", "p": 1.5, "s": true, "u": "kg", "w": true}, {"n": "Bananas", "ar": "موز", "p": 1.75, "s": true, "u": "kg", "w": true}, {"n": "Cucumbers", "ar": "خيار", "p": 1.25, "s": true, "u": "kg", "w": true}, {"n": "Apples", "ar": "تفاح", "p": 2.5, "s": true, "u": "kg", "w": true}]}, {"n": "Pantry", "ar": "مواد غذائية", "items": [{"n": "Basmati rice 5kg", "ar": "أرز بسمتي 5 كجم", "p": 12, "s": true}, {"n": "Sugar 2kg", "ar": "سكر 2 كجم", "p": 3, "s": true}, {"n": "Olive oil 1L", "ar": "زيت زيتون 1 لتر", "p": 9, "s": true}, {"n": "Pasta 500g", "ar": "معكرونة 500 جم", "p": 1.25, "s": true}]}, {"n": "Beverages", "ar": "مشروبات", "items": [{"n": "Water 6 pack", "ar": "ماء 6 حبات", "p": 2, "s": true}, {"n": "Orange juice 1L", "ar": "عصير برتقال 1 لتر", "p": 2.5, "s": true}, {"n": "Soft drink can", "ar": "مشروب غازي علبة", "p": 0.75, "s": true}]}, {"n": "Household", "ar": "منزلية", "items": [{"n": "Dish soap", "ar": "سائل جلي", "p": 2.5, "s": true}, {"n": "Laundry detergent 3L", "ar": "مسحوق غسيل 3 لتر", "p": 9, "s": true}, {"n": "Tissue box", "ar": "علبة مناديل", "p": 1.5, "s": true}]}, {"n": "Electronics", "ar": "إلكترونيات", "items": [{"n": "USB-C cable", "ar": "كيبل USB-C", "p": 8, "s": true}, {"n": "Power bank", "ar": "باور بنك", "p": 25, "s": true, "sr": true, "wm": 12}]}], "fashion": [{"n": "Men", "ar": "رجالي", "items": [{"n": "Cotton t-shirt", "ar": "تيشيرت قطن", "p": 15, "s": true}, {"n": "Slim jeans", "ar": "جينز سليم", "p": 40, "s": true}, {"n": "Dishdasha", "ar": "دشداشة", "p": 45, "s": true}]}, {"n": "Women", "ar": "نسائي", "items": [{"n": "Abaya", "ar": "عباية", "p": 65, "s": true}, {"n": "Summer dress", "ar": "فستان صيفي", "p": 48, "s": true}, {"n": "Scarf", "ar": "شيلة", "p": 12, "s": true}]}, {"n": "Kids", "ar": "أطفال", "items": [{"n": "Kids hoodie", "ar": "هودي أطفال", "p": 20, "s": true}, {"n": "Kids sneakers", "ar": "حذاء رياضي أطفال", "p": 28, "s": true}]}, {"n": "Accessories", "ar": "إكسسوارات", "items": [{"n": "Leather belt", "ar": "حزام جلد", "p": 18, "s": true}, {"n": "Sunglasses", "ar": "نظارة شمسية", "p": 30, "s": true}]}], "electronics": [{"n": "Phones", "ar": "هواتف", "items": [{"n": "Smartphone 128GB", "ar": "هاتف ذكي 128 جيجا", "p": 350, "s": true, "sr": true, "wm": 12}, {"n": "Smartphone 256GB", "ar": "هاتف ذكي 256 جيجا", "p": 480, "s": true, "sr": true, "wm": 12}]}, {"n": "Accessories", "ar": "إكسسوارات", "items": [{"n": "Fast charger 25W", "ar": "شاحن سريع 25 واط", "p": 20, "s": true}, {"n": "Phone case", "ar": "كفر جوال", "p": 12, "s": true}, {"n": "Screen protector", "ar": "حماية شاشة", "p": 8, "s": true}, {"n": "Wireless earbuds", "ar": "سماعات لاسلكية", "p": 60, "s": true, "sr": true, "wm": 6}]}, {"n": "Computers", "ar": "كمبيوتر", "items": [{"n": "Laptop 14in", "ar": "لابتوب 14 بوصة", "p": 650, "s": true, "sr": true, "wm": 12}, {"n": "Wireless mouse", "ar": "ماوس لاسلكي", "p": 15, "s": true}]}, {"n": "Services", "ar": "خدمات", "items": [{"n": "Screen fitting", "ar": "تركيب حماية", "p": 3, "t": "service", "d": 10}]}], "stationery": [{"n": "Writing", "ar": "أدوات كتابة", "items": [{"n": "Ballpoint pens x10", "ar": "أقلام حبر 10 حبات", "p": 3, "s": true}, {"n": "Pencils x12", "ar": "أقلام رصاص 12 حبة", "p": 2, "s": true}, {"n": "Highlighters x4", "ar": "أقلام تحديد 4", "p": 3.5, "s": true}]}, {"n": "Paper", "ar": "ورق", "items": [{"n": "A4 paper ream", "ar": "رزمة ورق A4", "p": 6, "s": true}, {"n": "Notebook A5", "ar": "دفتر A5", "p": 2.5, "s": true}]}, {"n": "School", "ar": "مدرسية", "items": [{"n": "School bag", "ar": "حقيبة مدرسية", "p": 25, "s": true}, {"n": "Geometry set", "ar": "طقم هندسة", "p": 4, "s": true}, {"n": "Coloured pencils x24", "ar": "ألوان خشبية 24", "p": 5, "s": true}]}, {"n": "Services", "ar": "خدمات", "items": [{"n": "Printing per page", "ar": "طباعة لكل صفحة", "p": 0.15, "t": "service"}, {"n": "Lamination", "ar": "تغليف حراري", "p": 1, "t": "service"}]}], "perfume": [{"n": "Oud", "ar": "عود", "items": [{"n": "Cambodian oud 1 tola", "ar": "دهن عود كمبودي تولة", "p": 120, "s": true}, {"n": "Oud wood 50g", "ar": "عود بخور 50 جم", "p": 80, "s": true}]}, {"n": "Perfumes", "ar": "عطور", "items": [{"n": "Rose oud EDP 100ml", "ar": "عطر ورد وعود 100 مل", "p": 65, "s": true}, {"n": "Musk tahara 50ml", "ar": "مسك الطهارة 50 مل", "p": 15, "s": true}, {"n": "Amber EDP 100ml", "ar": "عطر عنبر 100 مل", "p": 55, "s": true}]}, {"n": "Bakhoor", "ar": "بخور", "items": [{"n": "Bakhoor box", "ar": "علبة بخور", "p": 25, "s": true}, {"n": "Mabkhara", "ar": "مبخرة", "p": 18, "s": true}]}, {"n": "Gift sets", "ar": "أطقم هدايا", "items": [{"n": "Luxury gift set", "ar": "طقم هدايا فاخر", "p": 150, "s": true}]}], "jewelry": [{"n": "Gold", "ar": "ذهب", "items": [{"n": "Gold bangle 21K", "ar": "إسوارة ذهب 21", "p": 900, "s": true, "sr": true}, {"n": "Gold chain 18K", "ar": "سلسلة ذهب 18", "p": 650, "s": true, "sr": true}]}, {"n": "Diamonds", "ar": "ألماس", "items": [{"n": "Diamond ring", "ar": "خاتم ألماس", "p": 1800, "s": true, "sr": true, "wm": 24}, {"n": "Diamond earrings", "ar": "حلق ألماس", "p": 1500, "s": true, "sr": true, "wm": 24}]}, {"n": "Silver", "ar": "فضة", "items": [{"n": "Silver ring", "ar": "خاتم فضة", "p": 45, "s": true}, {"n": "Silver bracelet", "ar": "إسوارة فضة", "p": 60, "s": true}]}, {"n": "Services", "ar": "خدمات", "items": [{"n": "Jewelry cleaning", "ar": "تنظيف مجوهرات", "p": 10, "t": "service", "d": 20}, {"n": "Ring resizing", "ar": "تعديل مقاس خاتم", "p": 25, "t": "service", "d": 60}]}], "florist": [{"n": "Bouquets", "ar": "باقات", "items": [{"n": "Red roses bouquet", "ar": "باقة ورد أحمر", "p": 45}, {"n": "Mixed seasonal bouquet", "ar": "باقة موسمية", "p": 35}, {"n": "Luxury box arrangement", "ar": "تنسيق بوكس فاخر", "p": 85}]}, {"n": "Plants", "ar": "نباتات", "items": [{"n": "Orchid pot", "ar": "أوركيد", "p": 40, "s": true}, {"n": "Succulent", "ar": "صبار صغير", "p": 8, "s": true}]}, {"n": "Add-ons", "ar": "إضافات", "items": [{"n": "Greeting card", "ar": "بطاقة إهداء", "p": 2, "s": true}, {"n": "Chocolate box", "ar": "علبة شوكولاتة", "p": 15, "s": true}, {"n": "Balloon", "ar": "بالون", "p": 5, "s": true}]}], "salon": [{"n": "Hair", "ar": "شعر", "items": [{"n": "Haircut", "ar": "قص شعر", "p": 12, "t": "service", "d": 30}, {"n": "Blow dry", "ar": "سشوار", "p": 15, "t": "service", "d": 45}, {"n": "Hair colour", "ar": "صبغة شعر", "p": 60, "t": "service", "d": 120}, {"n": "Keratin", "ar": "كيراتين", "p": 150, "t": "service", "d": 180}]}, {"n": "Beard & grooming", "ar": "لحية وعناية", "items": [{"n": "Beard trim", "ar": "تهذيب لحية", "p": 8, "t": "service", "d": 20}, {"n": "Face threading", "ar": "خيط وجه", "p": 6, "t": "service", "d": 15}]}, {"n": "Nails", "ar": "أظافر", "items": [{"n": "Manicure", "ar": "مانيكير", "p": 15, "t": "service", "d": 40}, {"n": "Pedicure", "ar": "باديكير", "p": 20, "t": "service", "d": 50}]}, {"n": "Retail", "ar": "منتجات", "items": [{"n": "Shampoo 300ml", "ar": "شامبو 300 مل", "p": 14, "s": true}, {"n": "Hair serum", "ar": "سيروم شعر", "p": 18, "s": true}]}], "spa": [{"n": "Massage", "ar": "مساج", "items": [{"n": "Swedish massage 60m", "ar": "مساج سويدي 60 د", "p": 55, "t": "service", "d": 60}, {"n": "Deep tissue 60m", "ar": "مساج عميق 60 د", "p": 65, "t": "service", "d": 60}, {"n": "Hot stone 90m", "ar": "أحجار ساخنة 90 د", "p": 85, "t": "service", "d": 90}]}, {"n": "Facials", "ar": "عناية بالبشرة", "items": [{"n": "Hydrating facial", "ar": "تنظيف بشرة مرطب", "p": 45, "t": "service", "d": 60}, {"n": "Moroccan bath", "ar": "حمام مغربي", "p": 50, "t": "service", "d": 75}]}, {"n": "Packages", "ar": "باقات", "items": [{"n": "Couple retreat", "ar": "باقة الأزواج", "p": 180, "t": "service", "d": 120}]}, {"n": "Retail", "ar": "منتجات", "items": [{"n": "Body oil", "ar": "زيت جسم", "p": 22, "s": true}, {"n": "Face mask", "ar": "ماسك وجه", "p": 12, "s": true}]}], "laundry": [{"n": "Wash & iron", "ar": "غسيل وكوي", "items": [{"n": "Shirt", "ar": "قميص", "p": 1.5, "t": "service"}, {"n": "Trousers", "ar": "بنطلون", "p": 1.75, "t": "service"}, {"n": "Dishdasha", "ar": "دشداشة", "p": 2, "t": "service"}, {"n": "Abaya", "ar": "عباية", "p": 3, "t": "service"}]}, {"n": "Dry clean", "ar": "تنظيف جاف", "items": [{"n": "Suit 2pc", "ar": "بدلة قطعتين", "p": 8, "t": "service"}, {"n": "Dress", "ar": "فستان", "p": 7, "t": "service"}, {"n": "Coat", "ar": "معطف", "p": 9, "t": "service"}]}, {"n": "Iron only", "ar": "كوي فقط", "items": [{"n": "Iron shirt", "ar": "كوي قميص", "p": 0.75, "t": "service"}, {"n": "Iron dishdasha", "ar": "كوي دشداشة", "p": 1, "t": "service"}]}, {"n": "Home items", "ar": "مفروشات", "items": [{"n": "Blanket", "ar": "بطانية", "p": 10, "t": "service"}, {"n": "Carpet per m2", "ar": "سجاد لكل م2", "p": 4, "t": "service"}, {"n": "Curtain per m", "ar": "ستارة لكل متر", "p": 3, "t": "service"}]}], "car_wash": [{"n": "Wash", "ar": "غسيل", "items": [{"n": "Exterior wash", "ar": "غسيل خارجي", "p": 6, "t": "service", "d": 20}, {"n": "Full wash", "ar": "غسيل كامل", "p": 10, "t": "service", "d": 40}, {"n": "SUV full wash", "ar": "غسيل كامل SUV", "p": 13, "t": "service", "d": 45}]}, {"n": "Detailing", "ar": "تلميع", "items": [{"n": "Interior detailing", "ar": "تنظيف داخلي عميق", "p": 45, "t": "service", "d": 120}, {"n": "Polish & wax", "ar": "تلميع وواكس", "p": 40, "t": "service", "d": 90}, {"n": "Ceramic coating", "ar": "نانو سيراميك", "p": 250, "t": "service", "d": 480}]}, {"n": "Extras", "ar": "إضافات", "items": [{"n": "Engine wash", "ar": "غسيل مكينة", "p": 8, "t": "service", "d": 20}, {"n": "Air freshener", "ar": "معطر سيارة", "p": 3, "s": true}]}], "gym": [{"n": "Memberships", "ar": "اشتراكات", "items": [{"n": "Monthly membership", "ar": "اشتراك شهري", "p": 50, "t": "service"}, {"n": "3-month membership", "ar": "اشتراك 3 أشهر", "p": 135, "t": "service"}, {"n": "Annual membership", "ar": "اشتراك سنوي", "p": 450, "t": "service"}, {"n": "Day pass", "ar": "دخول يومي", "p": 8, "t": "service"}]}, {"n": "Classes", "ar": "حصص", "items": [{"n": "Personal training session", "ar": "حصة تدريب شخصي", "p": 30, "t": "service", "d": 60}, {"n": "Yoga class", "ar": "حصة يوغا", "p": 12, "t": "service", "d": 60}, {"n": "Spinning class", "ar": "حصة سبيننغ", "p": 12, "t": "service", "d": 45}]}, {"n": "Shop", "ar": "متجر", "items": [{"n": "Protein shake", "ar": "بروتين شيك", "p": 5}, {"n": "Water", "ar": "ماء", "p": 0.75, "s": true}, {"n": "Gym towel", "ar": "منشفة رياضية", "p": 10, "s": true}]}], "repair": [{"n": "Phone repair", "ar": "صيانة جوالات", "items": [{"n": "Screen replacement", "ar": "تبديل شاشة", "p": 60, "t": "service", "d": 60}, {"n": "Battery replacement", "ar": "تبديل بطارية", "p": 30, "t": "service", "d": 40}, {"n": "Charging port fix", "ar": "إصلاح منفذ الشحن", "p": 20, "t": "service", "d": 45}]}, {"n": "Computer repair", "ar": "صيانة كمبيوتر", "items": [{"n": "OS reinstall", "ar": "تثبيت نظام", "p": 20, "t": "service", "d": 90}, {"n": "Diagnostics", "ar": "فحص", "p": 10, "t": "service", "d": 30}, {"n": "Virus removal", "ar": "إزالة فيروسات", "p": 15, "t": "service", "d": 60}]}, {"n": "Parts", "ar": "قطع غيار", "items": [{"n": "Phone screen part", "ar": "شاشة جوال قطعة", "p": 40, "s": true}, {"n": "Battery part", "ar": "بطارية قطعة", "p": 15, "s": true}]}], "wholesale": [{"n": "Beverages (cartons)", "ar": "مشروبات (كراتين)", "items": [{"n": "Water carton 24x330ml", "ar": "كرتون ماء 24×330", "p": 4, "s": true, "u": "box"}, {"n": "Soft drinks carton 24", "ar": "كرتون غازي 24", "p": 9, "s": true, "u": "box"}, {"n": "Juice carton 12", "ar": "كرتون عصير 12", "p": 10, "s": true, "u": "box"}]}, {"n": "Dry goods", "ar": "مواد جافة", "items": [{"n": "Rice bag 40kg", "ar": "كيس أرز 40 كجم", "p": 70, "s": true, "u": "pack"}, {"n": "Sugar bag 50kg", "ar": "كيس سكر 50 كجم", "p": 40, "s": true, "u": "pack"}, {"n": "Flour bag 50kg", "ar": "كيس طحين 50 كجم", "p": 30, "s": true, "u": "pack"}]}, {"n": "Cleaning", "ar": "منظفات", "items": [{"n": "Detergent carton", "ar": "كرتون منظف", "p": 22, "s": true, "u": "box"}, {"n": "Tissue carton", "ar": "كرتون مناديل", "p": 15, "s": true, "u": "box"}]}]}
$json$::jsonb)
on conflict (profile) do update set data = excluded.data;

create or replace function public._demo_amount(p_usd numeric, p_currency text, p_decimals int) returns bigint
language sql immutable set search_path = public as $$
  with r as (select p_usd * case p_currency when 'KWD' then 0.307 when 'BHD' then 0.376 when 'OMR' then 0.385
                 when 'JOD' then 0.709 when 'SAR' then 3.75 when 'AED' then 3.67 when 'QAR' then 3.64
                 when 'EGP' then 49 when 'GBP' then 0.79 when 'EUR' then 0.92 else 1 end as v),
       s as (select v, case when v < 2 then 0.05 when v < 20 then 0.25 when v < 200 then 1 else 5 end as step from r)
  select (greatest(round(v / step), 1) * step * power(10, p_decimals))::bigint from s;
$$;

create or replace function public.load_demo_data(p_tenant uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  t tenants%rowtype; v_branch uuid; v_cat uuid; c jsonb; i jsonb; v_item uuid;
  v_sort int := 0; v_n int := 0; v_price bigint; v_cost bigint; v_type text; v_qty numeric;
  v_stock bigint := 0; v_family text; v_profile text;
begin
  if my_role(p_tenant) is distinct from 'owner' then raise exception 'only the owner can load sample data' using errcode = 'ZT403'; end if;
  select * into t from tenants where id = p_tenant for update;
  if coalesce(t.settings->>'demo_loaded', 'false') = 'true' then
    raise exception 'sample data is already loaded' using errcode = 'ZT422';
  end if;
  v_profile := coalesce(t.business_profile, 'restaurant');
  if not exists (select 1 from demo_catalogs where profile = v_profile) then v_profile := 'restaurant'; end if;
  select family into v_family from business_profiles where key = v_profile;
  select id into v_branch from branches where tenant_id = p_tenant and is_active order by created_at limit 1;

  for c in select jsonb_array_elements(data) from demo_catalogs where profile = v_profile loop
    v_sort := v_sort + 1;
    insert into categories(tenant_id, name, name_ar, sort) values (p_tenant, c->>'n', c->>'ar', v_sort) returning id into v_cat;
    for i in select jsonb_array_elements(c->'items') loop
      v_n := v_n + 1;
      v_type := coalesce(i->>'t', 'standard');
      v_price := _demo_amount((i->>'p')::numeric, t.currency, t.currency_decimals);
      v_cost := round(v_price * case when v_type = 'service' then 0.15 else 0.4 end);
      insert into items(tenant_id, category_id, name, name_ar, sku, barcode, price, cost, item_type, unit,
                        track_stock, sold_by_weight, duration_min, course, warranty_months)
      values (p_tenant, v_cat, i->>'n', i->>'ar', 'DEMO-' || lpad(v_n::text, 3, '0'),
              case when v_family in ('retail','wholesale') and v_type <> 'service' then '29' || lpad((100000 + v_n)::text, 10, '0') end,
              v_price, v_cost, v_type, coalesce(i->>'u', 'pcs'),
              coalesce((i->>'s')::boolean, false), coalesce((i->>'w')::boolean, false),
              (i->>'d')::int, (i->>'k')::smallint, (i->>'wm')::int)
      returning id into v_item;
      if coalesce((i->>'s')::boolean, false) and v_branch is not null then
        v_qty := case when coalesce((i->>'w')::boolean, false) then 30 when v_price > 100 * power(10, t.currency_decimals) then 5 else 24 end;
        insert into stock_movements(tenant_id, branch_id, item_id, qty, reason, unit_cost, note, created_by)
        values (p_tenant, v_branch, v_item, v_qty, 'receipt', v_cost, 'Sample opening stock', auth.uid());
        v_stock := v_stock + round(v_qty * v_cost)::bigint;
      end if;
    end loop;
  end loop;

  if v_stock > 0 then
    perform _post(p_tenant, v_branch, 'stock_receipt', null, 'Sample opening stock', jsonb_build_array(
      jsonb_build_object('key','inventory','debit',v_stock), jsonb_build_object('key','opening_balance','credit',v_stock)));
  end if;

  insert into customers(tenant_id, name, phone, email, tags, birthday)
  values (p_tenant, 'Ahmad Al-Salem', '+000 5550 0101', 'ahmad@example.com', array['vip'], (current_date + 5) - interval '30 years'),
         (p_tenant, 'Noura Al-Harbi', '+000 5550 0102', 'noura@example.com', array['regular'], null),
         (p_tenant, 'Khalid Trading Co.', '+000 5550 0103', 'accounts@example.com', array['b2b'], null)
  on conflict do nothing;
  insert into suppliers(tenant_id, name, name_ar, phone) values (p_tenant, 'Gulf Supplies Co.', 'شركة الخليج للتوريدات', '+000 5550 0200');

  if has_feature(p_tenant, 'tables') and v_branch is not null
     and not exists (select 1 from dining_tables where branch_id = v_branch) then
    insert into dining_tables(tenant_id, branch_id, area, name, seats, x, y, shape)
    select p_tenant, v_branch, case when g <= 6 then 'Main' else 'Terrace' end, 'T' || g,
           case when g % 3 = 0 then 6 when g % 2 = 0 then 2 else 4 end,
           ((g - 1) % 4) * 140 + 40, ((g - 1) / 4) * 140 + 40, case when g % 3 = 0 then 'long' when g % 2 = 0 then 'round' else 'square' end
    from generate_series(1, 8) g;
  end if;

  update tenants set settings = coalesce(settings, '{}'::jsonb) || jsonb_build_object('demo_loaded', true) where id = p_tenant;
  return jsonb_build_object('profile', v_profile, 'categories', v_sort, 'items', v_n);
end $$;

create or replace function public.clear_demo_data(p_tenant uuid) returns int
language plpgsql security definer set search_path = public as $$
declare v int;
begin
  if my_role(p_tenant) is distinct from 'owner' then raise exception 'only the owner can clear sample data' using errcode = 'ZT403'; end if;
  update items set is_active = false where tenant_id = p_tenant and sku like 'DEMO-%' and is_active;
  get diagnostics v = row_count;
  update tenants set settings = coalesce(settings, '{}'::jsonb) || jsonb_build_object('demo_cleared', true) where id = p_tenant;
  return v;
end $$;

revoke execute on function public._demo_amount(numeric, text, int) from public, anon, authenticated;
grant execute on function public.load_demo_data(uuid), public.clear_demo_data(uuid) to authenticated;
-- Gyms book classes and personal-training sessions: the calendar is on by default (the till already opens in calendar mode).
update public.business_profiles set modules = modules || '{"appointments": 2}'::jsonb where key = 'gym';
-- Z Trust · subscriptions: plan catalog, trial status, upgrade / downgrade requests.
-- Prices live in one table (USD cents) so they can be changed without a release. Payment is provider-agnostic:
-- a paid change is recorded as a pending request; whichever gateway is connected confirms it by calling
-- activate_subscription() with the service role (webhook). Free moves apply at once when usage fits.

create table if not exists public.plans (
  code text primary key,
  sort int not null default 0,
  name_en text not null, name_ar text not null,
  tagline_en text not null default '', tagline_ar text not null default '',
  monthly_cents int not null check (monthly_cents >= 0),
  annual_cents int not null check (annual_cents >= 0),
  max_branches int, max_users int,                 -- null = unlimited
  highlights jsonb not null default '[]',          -- [{en, ar}]
  is_public boolean not null default true,
  is_popular boolean not null default false
);
alter table public.plans enable row level security;
drop policy if exists plans_read on public.plans;
create policy plans_read on public.plans for select to anon, authenticated using (is_public);
grant select on public.plans to anon, authenticated;

insert into public.plans(code, sort, name_en, name_ar, tagline_en, tagline_ar, monthly_cents, annual_cents, max_branches, max_users, is_popular, highlights) values
 ('free', 1, 'Free', 'المجانية', 'Start selling today', 'ابدأ البيع اليوم', 0, 0, 1, 2, false,
  '[{"en":"1 branch, 2 users","ar":"فرع واحد ومستخدمان"},{"en":"All modules for your business type","ar":"كل الوحدات الخاصة بنوع نشاطك"},{"en":"Arabic and English","ar":"عربي وإنجليزي"}]'),
 ('starter', 2, 'Starter', 'البداية', 'For a single shop', 'لمحل واحد', 900, 9000, 1, 5, false,
  '[{"en":"1 branch, 5 users","ar":"فرع واحد و5 مستخدمين"},{"en":"All modules for your business type","ar":"كل الوحدات الخاصة بنوع نشاطك"},{"en":"Roles, approvals and PINs for the team","ar":"أدوار وموافقات وأرقام سرية للفريق"}]'),
 ('business', 3, 'Business', 'الأعمال', 'For growing teams', 'للفرق المتنامية', 1900, 19000, 3, 15, true,
  '[{"en":"3 branches, 15 users","ar":"3 فروع و15 مستخدماً"},{"en":"All modules for your business type","ar":"كل الوحدات الخاصة بنوع نشاطك"},{"en":"Reports per branch and stock transfers","ar":"تقارير لكل فرع وتحويلات مخزون"}]'),
 ('pro', 4, 'Pro', 'الاحترافية', 'For chains and wholesalers', 'للسلاسل وتجار الجملة', 2900, 29000, null, null, false,
  '[{"en":"Unlimited branches and users","ar":"فروع ومستخدمون بلا حدود"},{"en":"All modules for your business type","ar":"كل الوحدات الخاصة بنوع نشاطك"},{"en":"Built for chains and franchises","ar":"مصممة للسلاسل والامتيازات"}]')
on conflict (code) do update set highlights = excluded.highlights;

alter table public.tenants add column if not exists billing_cycle text check (billing_cycle in ('monthly','annual'));
alter table public.tenants add column if not exists plan_renews_at timestamptz;

create table if not exists public.subscription_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  created_at timestamptz not null default now(),
  created_by uuid,
  kind text not null check (kind in ('request','activated','downgraded','cancelled')),
  status text not null default 'done' check (status in ('pending_payment','done','cancelled')),
  from_plan text, to_plan text not null references public.plans(code),
  cycle text check (cycle in ('monthly','annual')),
  amount_cents int not null default 0,
  provider text, provider_ref text
);
create index if not exists subscription_events_tenant on public.subscription_events(tenant_id, created_at desc);
create unique index if not exists subscription_events_one_pending on public.subscription_events(tenant_id) where status = 'pending_payment';
alter table public.subscription_events enable row level security;
drop policy if exists subscription_events_read on public.subscription_events;
create policy subscription_events_read on public.subscription_events for select to authenticated using (public.my_role(tenant_id) = 'owner');
grant select on public.subscription_events to authenticated;

-- the guard also protects the new billing columns
create or replace function public.guard_tenant_update() returns trigger language plpgsql as $$
begin
  if current_setting('zt.trusted', true) = 'on' or current_user in ('postgres','service_role','supabase_admin') then return new; end if;
  if new.plan is distinct from old.plan or new.trial_ends_at is distinct from old.trial_ends_at
     or new.billing_cycle is distinct from old.billing_cycle or new.plan_renews_at is distinct from old.plan_renews_at
     or new.addons is distinct from old.addons or new.features is distinct from old.features
     or new.business_profile is distinct from old.business_profile or new.business_type is distinct from old.business_type
     or new.currency is distinct from old.currency or new.currency_decimals is distinct from old.currency_decimals
     or new.country_code is distinct from old.country_code then
    raise exception 'these fields cannot be changed here' using errcode = '42501';
  end if;
  return new;
end $$;

create or replace function public._plan_usage(p_tenant uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'branches', (select count(*) from branches where tenant_id = p_tenant and is_active),
    'users', (select count(*) from memberships where tenant_id = p_tenant and is_active));
$$;

-- what the owner sees on the Subscription page
create or replace function public.subscription_status(p_tenant uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare t tenants%rowtype; pl plans%rowtype; v_state text;
begin
  if not is_member(p_tenant) then raise exception 'not allowed' using errcode = '42501'; end if;
  select * into t from tenants where id = p_tenant;
  select * into pl from plans where code = t.plan;
  v_state := case when t.plan = 'trial' and t.trial_ends_at >= now() then 'trial'
                  when t.plan = 'trial' then 'trial_ended'
                  when t.plan_renews_at is not null and t.plan_renews_at < now() then 'past_due'
                  else 'active' end;
  return jsonb_build_object(
    'plan', t.plan, 'state', v_state, 'cycle', t.billing_cycle, 'renews_at', t.plan_renews_at,
    'trial_ends_at', t.trial_ends_at,
    'trial_days_left', greatest(0, ceil(extract(epoch from (t.trial_ends_at - now())) / 86400.0))::int,
    'usage', _plan_usage(p_tenant),
    'limits', jsonb_build_object('branches', pl.max_branches, 'users', pl.max_users),
    'pending', (select jsonb_build_object('id', e.id, 'to_plan', e.to_plan, 'cycle', e.cycle, 'amount_cents', e.amount_cents, 'created_at', e.created_at)
                from subscription_events e where e.tenant_id = p_tenant and e.status = 'pending_payment'));
end $$;

create or replace function public._apply_plan(p_tenant uuid, p_plan text, p_cycle text, p_until timestamptz) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform set_config('zt.trusted', 'on', true);
  update tenants set plan = p_plan, billing_cycle = p_cycle, plan_renews_at = p_until where id = p_tenant;
  perform set_config('zt.trusted', 'off', true);
end $$;

-- owner: ask for another plan. Free applies at once (when usage fits); paid waits for payment confirmation.
create or replace function public.request_plan_change(p_tenant uuid, p_plan text, p_cycle text default 'monthly') returns jsonb
language plpgsql security definer set search_path = public as $$
declare t tenants%rowtype; pl plans%rowtype; u jsonb; v_amount int; v_id uuid;
begin
  if my_role(p_tenant) is distinct from 'owner' then raise exception 'only the owner can change the plan' using errcode = 'ZT403'; end if;
  select * into t from tenants where id = p_tenant for update;
  select * into pl from plans where code = p_plan and is_public;
  if not found then raise exception 'unknown plan' using errcode = 'ZT422'; end if;
  if p_cycle not in ('monthly','annual') then raise exception 'unknown billing cycle' using errcode = 'ZT422'; end if;
  if t.plan = p_plan and coalesce(t.billing_cycle, 'monthly') = p_cycle then raise exception 'you are already on this plan' using errcode = 'ZT422'; end if;
  u := _plan_usage(p_tenant);
  if pl.max_branches is not null and (u->>'branches')::int > pl.max_branches then
    raise exception 'This plan allows % branch(es); you have %', pl.max_branches, u->>'branches' using errcode = 'ZT422', hint = 'plan_limit:branches';
  end if;
  if pl.max_users is not null and (u->>'users')::int > pl.max_users then
    raise exception 'This plan allows % user(s); you have %', pl.max_users, u->>'users' using errcode = 'ZT422', hint = 'plan_limit:users';
  end if;
  update subscription_events set status = 'cancelled' where tenant_id = p_tenant and status = 'pending_payment';
  v_amount := case when p_cycle = 'annual' then pl.annual_cents else pl.monthly_cents end;
  if v_amount = 0 then
    perform _apply_plan(p_tenant, p_plan, null, null);
    insert into subscription_events(tenant_id, created_by, kind, from_plan, to_plan, amount_cents)
    values (p_tenant, auth.uid(), 'downgraded', t.plan, p_plan, 0);
    return jsonb_build_object('status', 'active', 'plan', p_plan);
  end if;
  insert into subscription_events(tenant_id, created_by, kind, status, from_plan, to_plan, cycle, amount_cents)
  values (p_tenant, auth.uid(), 'request', 'pending_payment', t.plan, p_plan, p_cycle, v_amount) returning id into v_id;
  return jsonb_build_object('status', 'pending_payment', 'request_id', v_id, 'plan', p_plan, 'cycle', p_cycle, 'amount_cents', v_amount, 'currency', 'USD');
end $$;

create or replace function public.cancel_plan_request(p_tenant uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if my_role(p_tenant) is distinct from 'owner' then raise exception 'only the owner can change the plan' using errcode = 'ZT403'; end if;
  update subscription_events set status = 'cancelled' where tenant_id = p_tenant and status = 'pending_payment';
end $$;

-- payment gateway webhook (service role only): confirm a pending request and start the paid period
create or replace function public.activate_subscription(p_request uuid, p_provider text, p_provider_ref text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare e subscription_events%rowtype; v_until timestamptz;
begin
  select * into e from subscription_events where id = p_request for update;
  if not found then raise exception 'unknown request' using errcode = 'ZT422'; end if;
  if e.status = 'done' then return jsonb_build_object('status', 'already_active'); end if;      -- webhooks retry
  if e.status <> 'pending_payment' then raise exception 'request is %', e.status using errcode = 'ZT422'; end if;
  v_until := now() + case when e.cycle = 'annual' then interval '1 year' else interval '1 month' end;
  perform _apply_plan(e.tenant_id, e.to_plan, e.cycle, v_until);
  update subscription_events set status = 'done', kind = 'activated', provider = p_provider, provider_ref = p_provider_ref where id = p_request;
  return jsonb_build_object('status', 'active', 'plan', e.to_plan, 'renews_at', v_until);
end $$;

-- plan limits: a paid or free plan caps active branches and users; the trial is unlimited
create or replace function public.plan_limit_gate() returns trigger language plpgsql security definer set search_path = public as $$
declare pl plans%rowtype; n int;
begin
  if tg_op = 'UPDATE' and not (new.is_active and not old.is_active) then return new; end if;
  if not new.is_active then return new; end if;
  select p.* into pl from plans p join tenants t on t.plan = p.code where t.id = new.tenant_id;
  if not found then return new; end if;
  if tg_table_name = 'branches' and pl.max_branches is not null then
    select count(*) into n from branches where tenant_id = new.tenant_id and is_active and id <> new.id;
    if n >= pl.max_branches then raise exception 'Your plan allows % branch(es). Upgrade to add more.', pl.max_branches using errcode = 'ZT422', hint = 'plan_limit:branches'; end if;
  elsif tg_table_name = 'memberships' and pl.max_users is not null then
    select count(*) into n from memberships where tenant_id = new.tenant_id and is_active and user_id <> new.user_id;
    if n >= pl.max_users then raise exception 'Your plan allows % user(s). Upgrade to add more.', pl.max_users using errcode = 'ZT422', hint = 'plan_limit:users'; end if;
  end if;
  return new;
end $$;
drop trigger if exists branches_plan_limit on public.branches;
create trigger branches_plan_limit before insert or update of is_active on public.branches for each row execute function public.plan_limit_gate();
drop trigger if exists memberships_plan_limit on public.memberships;
create trigger memberships_plan_limit before insert or update of is_active on public.memberships for each row execute function public.plan_limit_gate();

revoke execute on function public._plan_usage(uuid), public._apply_plan(uuid, text, text, timestamptz), public.plan_limit_gate(),
  public.activate_subscription(uuid, text, text) from public, anon, authenticated;
grant execute on function public.subscription_status(uuid), public.request_plan_change(uuid, text, text), public.cancel_plan_request(uuid) to authenticated;
grant execute on function public.activate_subscription(uuid, text, text) to service_role;
