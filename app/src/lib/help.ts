/**
 * The in-app guide. One list of questions per screen (keyed by its route).
 * Text is English and goes through the translator; write screen labels as [[Label]] using the exact English label
 * so each step shows the label as the user sees it.
 */
export interface HelpTopic {
  /** the question, as a user would ask it */
  q: string
  /** short numbered steps */
  steps: string[]
  /** one extra line: a caution or a shortcut */
  tip?: string
  /** shown only with one of these permissions ("a|b") */
  perm?: string
  /** shown only when this module is on */
  feature?: string
  /** extra search words */
  keys?: string
}

export const HELP: Record<string, HelpTopic[]> = {
  '/pos': [
    { q: 'How do I make a sale?', keys: 'sell cash card checkout بيع دفع كاش',
      steps: ['Tap the products, or scan the barcode. Each tap adds one to the ticket.', 'Tap a line on the ticket to change its quantity, add a note or give a discount.', 'Press [[Pay]], choose how the customer pays, then confirm. The receipt prints by itself.'],
      tip: 'F2 puts the cursor in the search box, so a scanner is always ready.' },
    { q: 'How do I put a sale on hold and serve the next customer?', keys: 'hold park تعليق',
      steps: ['Press [[Park]]. The ticket is kept with everything on it.', 'Serve the next customer as usual.', 'Open [[Parked sales]] and press [[Recall]] to bring the first ticket back.'],
      tip: 'Parked sales stay on this device and in this branch until you recall or delete them.' },
    { q: 'The scanner says the code is unknown. What do I do?', keys: 'barcode scan not found باركود',
      steps: ['Check the barcode on the product in [[Products]]. It must match the printed code exactly.', 'If the product is new, press [[Add item]] in the red bar. The scanned code is already filled in.', 'Save it. The product goes into the catalogue and onto the ticket.'] },
    { q: 'Can I sell when the internet is down?', keys: 'offline internet انقطاع',
      steps: ['Yes. Keep selling as usual; the sale is marked [[Saved offline]].', 'When the connection returns the sales are sent by themselves.', 'To check, open [[Sales]] and look at [[Waiting to sync]].'],
      tip: 'Open the till once while online each day, so the products and prices on the device are fresh.' },
  ],
  '/shift': [
    { q: 'How do I open and close my shift?', keys: 'drawer float z report وردية درج',
      steps: ['Count the cash in the drawer, type it in [[Opening cash float]] and press [[Open shift]].', 'At the end of the day count the drawer again and type it in [[Counted cash]].', 'Press [[Close shift and print Z report]]. The report shows what is over or short.'],
      tip: '[[Print X report]] shows the figures so far without closing the shift.' },
    { q: 'How do I record cash taken out of or put into the drawer?', keys: 'petty paid out مصروف من الدرج',
      steps: ['In [[Cash in / cash out]] choose [[Cash out]] or [[Cash in]].', 'Type the amount and the reason, and where the cash goes or comes from.', 'Press [[Save]]. The expected cash in the drawer changes at once.'] },
  ],
  '/sales': [
    { q: 'How do I refund an invoice or part of it?', keys: 'return credit note مرتجع استرجاع',
      steps: ['Find the invoice by its number, the customer name or the phone, and open it.', 'Press [[Refund items]], set the quantity to return on each line and write the reason.', 'Choose how the money goes back, then press [[Issue refund]]. A credit note is printed.'],
      tip: 'An invoice is never deleted. A refund keeps the record and puts the stock back.' },
    { q: 'How do I take a payment for an unpaid invoice?', keys: 'credit balance دفعة آجل',
      steps: ['Open the invoice. [[Balance due]] shows what is still owed.', 'Press [[Receive payment]], type the amount and choose the payment method.', 'Press [[Record payment]].'],
      tip: '[[Send payment link]] lets the customer pay from their phone.' },
    { q: 'How do I print an invoice again?', keys: 'reprint copy إعادة طباعة',
      steps: ['Open the invoice from the list.', 'Press [[Reprint (COPY)]]. The copy is marked so it cannot pass as the original.'] },
  ],
  '/quotes': [
    { q: 'How do I write a quotation and turn it into an invoice?', keys: 'quote estimate عرض سعر أمر بيع',
      steps: ['Press [[New]], choose the customer and add the items with their prices.', 'Press [[Save]], then [[Mark as sent]] when the customer has it.', 'When the customer agrees press [[Accepted → sales order]], then [[Invoice at the till]] to take the payment.'],
      tip: 'The plus buttons beside the customer and the search add a new customer or item without leaving the form.' },
    { q: 'How do I record that the goods were delivered?', keys: 'delivery note إذن تسليم',
      steps: ['Open the sales order and press [[Create delivery note]].', 'Print it for the customer to sign.', 'Press [[Mark as delivered]] when it is handed over.'] },
  ],
  '/customers': [
    { q: 'How do I add or change a customer?', keys: 'client عميل زبون',
      steps: ['Press [[Add customer]] and fill in the name and the phone.', 'To change one, open the customer and press [[Edit]].', 'Set a [[Credit limit]] if the customer may buy on account, and a [[Price list]] for special prices.'],
      tip: 'One phone number belongs to one customer, so the till finds them in a second.' },
    { q: 'How do I see what a customer owes and bought?', keys: 'statement balance كشف حساب',
      steps: ['Open the customer. [[Balance owed]] and [[Net purchases]] are at the top.', 'Press [[Statement of account]] for every invoice and payment in a period, ready to print.', 'Use [[Add note]] to keep a follow-up date.'] },
    { q: 'How do I remove a customer?', keys: 'archive delete remove أرشفة حذف',
      steps: ['Open the customer and press [[Archive]]. They leave the lists and the till; their sales and statement stay.', 'Press [[Archived]] above the list to see archived customers, and [[Restore]] to bring one back.', '[[Delete]] works only for a customer with no sales or other records.'],
      tip: 'A customer who still owes money cannot be archived until the balance is settled.' },
  ],
  '/calendar': [
    { q: 'How do I book an appointment?', keys: 'booking appointment موعد حجز',
      steps: ['Press [[New appointment]], or tap the free time in the column of the staff member.', 'Choose the customer and the services. The length is worked out from the services.', 'Set the [[Priority]] if it matters, then press [[Book]].'],
      tip: 'Two bookings for the same person at the same time are refused.' },
    { q: 'The customer arrived. How do I take the payment?', keys: 'checkout arrive دفع الموعد',
      steps: ['Open the appointment and press [[Arrived]].', 'When the service is done press [[Checkout]]. The till opens with the services on the ticket.', 'Take the payment as for any sale.'],
      tip: 'If the customer did not come, press [[No-show]] so the report shows it.' },
  ],
  '/reservations': [
    { q: 'How do I take a table reservation?', keys: 'table booking حجز طاولة',
      steps: ['Press [[New reservation]] and fill in the name, the mobile, the guests, the date and the time.', 'Choose a table, or leave [[Any table]].', 'Press [[Save]]. When the guests arrive press [[Seat]].'] },
    { q: 'The restaurant is full. How do I keep a waiting list?', keys: 'waiting queue انتظار',
      steps: ['Under [[Waitlist]] type the name, the mobile and the guests, then press [[Add]].', 'When a table is free press [[Table ready]] to tell the guest.', 'Press [[Seat]] when they sit, or [[Left]] if they went.'] },
  ],
  '/orders': [
    { q: 'How do I follow an order from start to hand-over?', keys: 'job card ticket work order تذكرة طلب',
      steps: ['Open the order. Set its [[Priority]] and the due time so urgent work is listed first.', 'Press [[Start work]] when it begins and [[Mark ready]] when it is finished.', 'Press [[Collect and pay]] when the customer comes. The till opens with the balance.'],
      tip: '[[Tell the customer on WhatsApp]] sends a ready message.' },
    { q: 'How do I take a deposit on an order?', keys: 'deposit advance عربون مقدم',
      steps: ['Open the order and press [[Take deposit]].', 'Type the amount and choose the payment method.', 'The deposit is taken off the total when the customer collects.'],
      tip: 'If the order is cancelled, [[Refund deposit]] gives it back.' },
  ],
  '/deliveries': [
    { q: 'How do I send an order out with a driver?', keys: 'driver delivery سائق توصيل',
      steps: ['Under [[All deliveries]] choose the driver on the order.', 'The driver presses [[Picked up]], then [[Delivered]] at the door.', 'If nobody answers, [[Could not deliver]] keeps the order for another try.'] },
    { q: 'How do I collect the cash the drivers hold?', keys: 'driver cash نقد السائق',
      steps: ['[[Cash with drivers]] shows what each driver holds.', 'Count the cash the driver hands in.', 'Press [[Receive cash]]. It goes into the open drawer.'] },
  ],
  '/kds': [
    { q: 'How does the kitchen screen work?', keys: 'kitchen kds مطبخ',
      steps: ['Each ticket is one order, oldest first. The colour changes as it waits.', 'Press [[Start]] when you begin and [[Ready]] when the food is up.', 'Tap one item to tick only that item.'],
      tip: 'Each station sees only its own items. Set this in Settings, [[Kitchen stations]].' },
  ],
  '/products': [
    { q: 'How do I add a product?', keys: 'item product new منتج صنف',
      steps: ['Press [[Add item]] and fill in the name, the price and the category.', 'The plus button beside the category adds a new one on the spot.', 'Add a [[Barcode]] and a photo if you have them, then press [[Save]].'],
      tip: 'Photos are made smaller when saved, so they load fast on every device.' },
    { q: 'How do I change a price, a recipe or the add-ons of a product?', keys: 'edit price recipe modifier تعديل سعر وصفة إضافات',
      steps: ['Tap the product in the list to open it.', 'Change the price or any field. Under [[Recipe]] set the ingredients and press [[Save recipe]].', 'Under [[Add-ons offered with this item]] tick the groups, then press [[Save]].'],
      tip: 'Past invoices keep the price they were sold at.' },
    { q: 'How do I bring in many products at once?', keys: 'import excel csv استيراد',
      steps: ['Press [[Import CSV / Excel export]].', 'Choose a file with one product per row: name, price, barcode and category.', 'The products are added at once. A message says how many came in and how many rows were left out.'] },
    { q: 'How do I organise categories, brands and price lists?', keys: 'category brand price list تصنيف علامة قائمة أسعار',
      steps: ['Use the tabs at the top: [[Categories]], [[Brands]], [[Add-ons]] and [[Price lists]].', 'In each one you can add, rename and switch off entries.', 'A price list gives chosen customers their own prices.'] },
  ],
  '/promotions': [
    { q: 'How do I create an offer?', keys: 'offer discount coupon happy hour عرض خصم كوبون',
      steps: ['Press [[New promotion]] and choose the kind, for example [[% off]] or [[Buy X get Y]].', 'Tick the items or categories it covers, and the dates or hours if it is limited.', 'Press [[Save]]. The till applies it by itself.'],
      tip: 'With a coupon code the offer applies only when the cashier types the code.' },
    { q: 'How do I change or stop an offer?', keys: 'edit stop offer تعديل إيقاف عرض',
      steps: ['Press [[Edit]] beside the offer and change anything in it.', 'To pause it, switch [[Active]] off. Switch it on again any time.', '[[Delete]] removes it; past invoices keep their discount.'] },
  ],
  '/inventory': [
    { q: 'How do I do a stock count?', keys: 'count stocktake جرد',
      steps: ['Open [[Stock count]].', 'Type what you counted beside each item. Leave the others empty.', 'Press [[Post count]]. Only the items with a difference are adjusted.'] },
    { q: 'How do I correct the stock of one item or write off damage?', keys: 'adjust damage waste تعديل تالف',
      steps: ['Open the item and press [[Adjust stock]].', 'Type the quantity and the reason.', 'For damaged or expired goods use [[Write off]] so the loss shows in the reports.'],
      tip: '[[Stock card]] lists every movement of the item, with who and when.' },
    { q: 'How do I move stock to another branch?', keys: 'transfer branch تحويل فرع', feature: 'transfers',
      steps: ['Open [[Transfers]], choose the branch and the items with their quantities.', 'Press [[Send transfer]].', 'The other branch presses [[Confirm arrival]] and the stock lands there.'] },
  ],
  '/purchasing': [
    { q: 'How do I make a purchase order?', keys: 'po supplier order أمر شراء مورد',
      steps: ['Press [[New purchase order]] and choose the supplier. The plus button beside it adds a new supplier without leaving the order.', 'Add the items with quantity and cost. The plus button on a line adds a new item.', 'Press [[Save draft]], then [[Approve]] and [[Mark as ordered]] when it is sent.'] },
    { q: 'The goods arrived. How do I receive them?', keys: 'receive grn استلام بضاعة',
      steps: ['Open the order and press [[Receive goods]].', 'Type what arrived on each line, or press [[Receive everything outstanding]].', 'Press [[Confirm receipt]]. The stock goes up at once.'],
      tip: 'Then [[Record supplier invoice]] so the amount shows in what you owe.' },
    { q: 'How do I change a supplier or send goods back?', keys: 'supplier return مورد مرتجع مشتريات',
      steps: ['Open [[Suppliers]] and press [[Edit]] beside the supplier.', 'To send goods back, open [[Returns to suppliers]].', 'Choose the supplier and the items, write the reason and press [[Return to supplier]].'] },
  ],
  '/dashboard': [
    { q: 'What does the dashboard show, and can I change it?', keys: 'kpi home لوحة مؤشرات',
      steps: ['It shows today at a glance: sales, profit, payment methods, busy hours and what needs attention.', 'Press [[Customize]] to choose which cards you see.', 'The owner sets the cards for each role in Settings, [[Dashboards]].'] },
  ],
  '/reports': [
    { q: 'How do I read a report for a period?', keys: 'report period filter تقرير فترة',
      steps: ['Choose the report from the groups at the top.', 'Choose the period: [[Today]], [[This month]] or [[Custom]] with two dates.', 'Narrow it by branch, cashier, category or payment method where the report offers them.'],
      tip: 'Tap a column heading to sort by it. The last row is the total.' },
    { q: 'How do I print a report or open it in Excel?', keys: 'export excel print تصدير طباعة',
      steps: ['Open the report and set the period.', 'Press [[Print]] for paper or PDF.', 'Press [[Export CSV]] for a file that opens in Excel.'] },
  ],
  '/accounting': [
    { q: 'How do I record an expense?', keys: 'expense مصروف',
      steps: ['Open [[Expenses]] and fill in the amount, the account and where the money came from.', 'The plus buttons add a new expense account, cost centre or supplier on the spot.', 'Press [[Record expense]].'],
      tip: 'Recorded by mistake? An accountant voids it with a reason; it stays on the list, crossed out.' },
    { q: 'How do I enter a journal entry?', keys: 'journal entry قيد يومية', perm: 'finance.view|finance.journal|payables.pay',
      steps: ['Open [[Journal]] and press [[New journal entry]].', 'Add the lines. Debits and credits must be equal.', 'Press [[Save draft]]. A second person presses [[Approve and post]].'],
      tip: 'A posted entry is never edited. It is reversed with a new entry, so the books stay honest.' },
    { q: 'How do I pay a supplier or see who owes us?', keys: 'payables receivables supplier payment ذمم مدينة دائنة', perm: 'finance.view|finance.journal|payables.pay',
      steps: ['Open [[Receivables & payables]].', 'The first list is what customers owe; the second is what you owe suppliers, by age.', 'Press [[Record payment]] beside a supplier to pay.'] },
    { q: 'How do I close a month?', keys: 'close month period إقفال شهر', perm: 'finance.view|finance.journal|payables.pay',
      steps: ['In [[Overview]], follow the [[Month-end checklist]] until every line is done.', 'Open [[Periods]] and press [[Close period]] for the finished month.', 'Nothing can be posted into a closed month. Only the owner can reopen it, with a reason.'] },
  ],
  '/hr': [
    { q: 'How do I add an employee?', keys: 'employee staff موظف',
      steps: ['Press [[Add employee]] and fill in the name, the job title and the basic salary.', 'Add the documents with their expiry dates to be warned before they run out.', 'Press [[Save]].'] },
    { q: 'How do I run the payroll for a month?', keys: 'payroll salary رواتب مسير',
      steps: ['Choose the month and press [[Prepare payroll]].', 'Check each line. You can type overtime, additions and deductions.', 'Press [[Post to accounts]], then [[Mark as paid from the bank]] when the salaries are sent.'],
      tip: '[[Print payslips]] gives one slip per employee; [[Bank transfer file (CSV)]] is for the bank.' },
    { q: 'How do I record leave or a salary advance?', keys: 'leave advance loan إجازة سلفة',
      steps: ['Press [[Record leave]], choose the employee, the kind and the dates.', 'For an advance press [[Give advance]] and type the amount and the monthly deduction.', 'The payroll takes the deduction each month until it is recovered.'] },
    { q: 'How do I change or cancel an advance?', keys: 'advance cancel edit سلفة إلغاء تعديل',
      steps: ['Open the [[Advances]] tab.', 'Press [[Edit]] beside the advance to change the monthly deduction.', 'Press [[Cancel advance]] when the employee pays the rest back: choose where the money returned and write the reason.'],
      tip: 'What payroll already deducted stays as it is. Only the part still to recover is returned.' },
  ],
  '/attendance': [
    { q: 'How do staff clock in and out?', keys: 'clock attendance حضور انصراف',
      steps: ['Each person opens this screen on their own login and presses [[Clock in]].', 'At the end of the shift they press [[Clock out]].', 'Managers see the hours per day and press [[Export CSV]] for payroll.'],
      tip: 'If a branch location is set, clocking in works only near the branch.' },
  ],
  '/subscription': [
    { q: 'What is in each package, and how do I upgrade?', keys: 'plan package upgrade price باقة ترقية اشتراك',
      steps: ['[[Compare packages]] lists what each package opens, line by line.', 'Under [[Plans]] press [[Upgrade]] on the package you want.', 'It opens as soon as the payment is confirmed. Everything you entered stays as it is.'] },
    { q: 'Why does the app say I reached the limit of my package?', keys: 'limit locked free حد مجاني مقفل',
      steps: ['Each package has a number of products, users and branches. The meters on this page show where you are.', 'Choose a larger package, or switch off what is over the limit.', 'Selling carries on at once after either one.'] },
  ],
  '/settings': [
    { q: 'How do I add staff and decide what each one may do?', keys: 'user role permission invite موظف صلاحيات دعوة',
      steps: ['Open [[Staff]] and fill in [[Invite staff]] with the e-mail, the name and the role, then press [[Send invitation]].', 'Open [[Roles & permissions]] to see or change what a role may do.', 'In [[Staff]] you can also limit a person to chosen branches.'],
      tip: 'Each person sets their own approval PIN in [[This device]].' },
    { q: 'How do I set the tax, the currency details and the receipt?', keys: 'tax vat receipt logo ضريبة إيصال شعار',
      steps: ['Open [[Business and receipt]].', 'In [[Sales tax]] set the rate, the name printed on receipts, and whether prices already include it.', 'In [[Receipt and invoice]] add the logo, the paper size and the receipt languages. The preview shows the result.'] },
    { q: 'How do I add a branch?', keys: 'branch location فرع',
      steps: ['Open [[Branches]] and press [[Add branch]].', 'Give it a short code, a name and its time zone, then press [[Save]].', 'Choose the branch you work in from the selector at the top of the screen.'],
      tip: 'Each branch has its own stock, shifts, tables and document numbers.' },
    { q: 'How do I switch a feature on or off?', keys: 'module feature enable ميزة تفعيل',
      steps: ['Open [[Business type & modules]].', 'Under [[Available modules]] use the switch beside the feature.', 'A feature from a higher package opens the Subscription page, so you can see what it costs first.'] },
  ],
  '/tasks': [
    { q: 'How do I add a task for myself or a colleague?', keys: 'todo follow up reminder',
      steps: ['Press [[New task]].', 'Write what needs doing, then choose the [[Priority]] and who it is [[For]].', 'Add a due day and time if it has a deadline, then press [[Save]].'],
      tip: 'Late and urgent tasks are listed first. [[Everyone]] shows the whole team’s tasks.' },
    { q: 'How do I finish, reopen or delete a task?',
      steps: ['Press the round tick beside the task to finish it. It moves to [[Done]].', 'To bring it back, open [[Done]] and press the arrow beside it.', 'To delete, press the pencil, then [[Delete]].'] },
  ],
}
