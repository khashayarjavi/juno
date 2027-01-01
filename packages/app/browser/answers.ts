/**
 * Twenty long answers as models write them, in English, Farsi and the two mixed (the director's point 7). Written for
 * these tests by the model that builds JUNO, not taken from his conversations. `~` stands for Farsi's half-space
 * (U+200C), which no source file may hold.
 */
const written = (text: string): string => text.replaceAll("~", "\u200c");

const plan = `## Moving the shop to the new checkout

Here is the plan. The old checkout stays in place until the new one has taken
real orders for a week, so that nothing is lost if something goes wrong. I have
split the work into four steps.

1. **Read the old code** and write down what it does today.

   - The cart total is computed in two places.
   - Discounts are applied *after* tax, which is probably a bug.

     You may want to keep it for now and fix it later, as a change of its own.

2. **Write the tests first.** A test like this one pins the total:

   \`\`\`ts
   it("adds tax once", () => {
     const total = cartTotal([{ price: 100, count: 2 }], { tax: 0.09 });
     expect(total).toBe(218);
   });
   \`\`\`

3. **Move one screen at a time.**
4. **Remove the old code** when the week has passed.

***

Things I will _not_ do without asking you:

- [x] Read the payment provider's documentation
- [ ] Change the payment provider
- [ ] Touch the database schema

The files I will change are \`src/checkout/cart/total.ts\` and
packages/shop/src/checkout/screens/payment/confirmation-screen.tsx, and nothing
else.`;

const compare = `### Which database should the project use?

Short version: **SQLite**, unless you expect more than one server.

| Database | Setup | Concurrent writes | Backups | Cost |
|:---------|:-----:|------------------:|---------|------|
| SQLite | none | one writer | copy the file | free |
| PostgreSQL | a server | many | \`pg_dump\` or snapshots | hosting |
| MySQL | a server | many | \`mysqldump\` | hosting |

Why SQLite fits here:

* The shop has one process.
* A file is easy to back up:

      sqlite3 shop.db ".backup shop-backup.db"

* Moving to PostgreSQL later is about a day of work, because all queries go
  through \`src/db/queries.ts\`.

> **Note.** SQLite's default journal mode blocks readers during a write.
> Turn on write-ahead logging once:
>
> \`\`\`sql
> PRAGMA journal_mode=WAL;
> \`\`\`
>
> It stays on for that file.

If you expect ~~several~~ more than one machine writing at once, take
PostgreSQL from the start. See [the SQLite notes](https://sqlite.org/whentouse.html)
for where its authors draw the line.`;

const debugging = `The crash happens because \`user.address\` is \`undefined\` for accounts made
before the address form existed. The stack trace says so:

\`\`\`text
TypeError: Cannot read properties of undefined (reading 'city')
    at formatAddress (src/format/address.ts:14:28)
    at InvoicePage (src/pages/invoice.tsx:52:11)
\`\`\`

Three ways to fix it, from smallest to largest:

1. Guard in the formatter:

   \`\`\`ts
   export function formatAddress(address?: Address): string {
       if (!address) return "No address on file";
       return [address.street, address.city].filter(Boolean).join(", ");
   }
   \`\`\`

2. Give old accounts an empty address with a migration.
3. Make the field required in the type, and fix every place the compiler
   then points at.

I recommend **1 now and 3 next week**. A migration (2) writes to every old row
and cannot easily be undone.

#### How to check it

- Open an account from before March.
- Print an invoice.
- The line should read __No address on file__.`;

const recipe = `# A simple flatbread

Makes **six** pieces. About forty minutes, most of it waiting.

## You need

- 300 g flour
- 180 ml warm water
- 1 tbsp oil
- 1 tsp salt

## Steps

1. Mix flour and salt. Add water and oil.
2. Knead for five minutes, until smooth.
3. Rest it under a cloth for thirty minutes.
4. Divide into six balls and roll each one thin.
5. Cook in a dry, very hot pan:
   - one minute on the first side, until it bubbles;
   - half a minute on the second.

---

*Tip:* stack the finished breads in a towel so they stay soft.

Common problems:

Too stiff
: add a spoon of water.

Tears when rolled
: let it rest ten more minutes.`;

const email = `Here is a draft. Change the dates if they are wrong.

---

**Subject:** Delivery of your order on Friday

Dear Ms Rahimi,

thank you for your order. We can deliver on **Friday, between 10 and 12**.
If nobody is home, the driver will call you at the number you gave us.

Kind regards,  
The flower shop

---

Two notes about the draft:

1. I did not promise a free replacement, because your terms page says
   replacements are decided case by case.
2. The sign-off has no name. Add yours if you like.`;

const shell = `To see which program holds the port:

~~~bash
# Linux and macOS
lsof -i :4173

# Windows, in PowerShell
Get-NetTCPConnection -LocalPort 4173 | Select-Object OwningProcess
~~~

Then stop it by its number. On Windows the path of the program is often long,
for example C:\\Users\\alireza\\AppData\\Local\\Programs\\juno\\node\\node.exe, and on
Linux it may be /home/alireza/projects/flower-shop/node_modules/.bin/vite.

Do **not** stop a program you do not know. If it is listed as \`System\`, it
belongs to Windows itself.`;

const review = `I read the pull request. Overall it is good; two things should change before
it is merged.

## Must fix

### 1. The key is written to the log

\`\`\`diff
- log.info(\`calling \${provider} with \${key}\`);
+ log.info(\`calling \${provider}\`);
\`\`\`

### 2. No time limit on the request

A provider that stops answering would hang the session:

\`\`\`ts
const answer = await fetch(address, {
  method: "POST",
  signal: AbortSignal.timeout(limits.connectMs),
});
\`\`\`

## Nice to have

- Rename \`doIt\` to something that says what it does.
- The test file has three copies of the same setup; a \`beforeEach\` would do.
- \`README.md\` still mentions the old flag \`--fast\`.

## What I did not check

The Windows build. I have no way to run it here.`;

const math = `Compound interest grows like this:

    balance = start * (1 + rate / periods) ** (periods * years)

With 100 000 000 at 18% a year, paid monthly:

| Years | Balance | Gain |
|------:|--------:|-----:|
| 1 | 119 561 817 | 19.6% |
| 2 | 142 950 281 | 43.0% |
| 5 | 244 321 978 | 144.3% |

Three things people get wrong:

1. The stated yearly rate is **not** what you earn in a year; monthly payment
   makes it a little more.
2. Inflation is not in this table. At 30% inflation every row is a *loss* in
   what the money buys.
3. A rate of 18% and 1.5% a month are the same statement, not two offers.

Use \`a * b\` for multiplication in a spreadsheet, and note that \`x_1\` and
\`x_2\` are names, not italics: x_1 + x_2 = x_3, and 2 * 3 * 4 = 24.`;

const explain = `**A hash is a fingerprint of a file.** The same file always gives the same
hash, and a file that differs by one letter gives a completely different one.

That gives you two uses:

- **Checking a download.** The maker publishes the hash; you compute yours:
  \`sha256sum juno-setup.exe\`. If they match, the file arrived whole.
- **Noticing a change.** Keep yesterday's hash, compare today's.

What a hash does *not* do:

* It does not hide the content of a short text. Someone can guess texts and
  compare.
* It does not say **who** made the file. For that you need a signature.

> A signature is a hash that only one person could have made,
and that everyone can check.

For more, read https://en.wikipedia.org/wiki/Cryptographic_hash_function (the
first two sections are enough).`;

const steps = `Setting up the server, step by step:

1. Install the dependencies:
   \`\`\`
   npm ci
   \`\`\`
2. Copy the settings file and fill it in:
   \`\`\`
   cp .env.example .env
   \`\`\`
   The file needs:

   | Name | What |
   |------|------|
   | \`PORT\` | where it listens |
   | \`SHOP_KEY\` | the payment key, **test** one only |

3. Start it:
   \`\`\`
   npm run serve
   \`\`\`

   You should see:

       listening on http://127.0.0.1:4173

4. Open that address.

If step 1 fails with \`EACCES\`, do not use \`sudo\`. Delete \`node_modules\` and try
again as yourself.`;

const farsiPlan = written(`## برنامه~ی راه~اندازی فروشگاه

سلام! در ادامه برنامه~ی کار را نوشته~ام. تا وقتی نسخه~ی تازه یک هفته سفارش واقعی
نگرفته باشد، نسخه~ی قدیمی سر جایش می~ماند.

1. **کد قدیمی را بخوانیم** و بنویسیم امروز چه می~کند.

   - جمع سبد خرید در دو جا حساب می~شود.
   - تخفیف *بعد* از مالیات اعمال می~شود که احتمالاً اشتباه است.

2. **اول آزمون بنویسیم:**

   \`\`\`ts
   expect(cartTotal(items, { tax: 0.09 })).toBe(218);
   \`\`\`

3. صفحه~ها را یکی~یکی جابه~جا کنیم.

***

- [x] خواندن راهنمای درگاه پرداخت
- [ ] تغییر درگاه پرداخت

> **توجه:** بدون اجازه~ی شما به پایگاه داده دست نمی~زنم.`);

const farsiTable = written(`### کدام را انتخاب کنیم؟

| گزینه | هزینه | سرعت | توضیح |
|---|---|---|---|
| میزبانی اشتراکی | کم | متوسط | برای شروع خوب است |
| سرور مجازی | متوسط | خوب | باید خودتان نگه~داری کنید |
| سرویس ابری | زیاد | عالی | برای فروش بالا |

**پیشنهاد من:** سرور مجازی.

دلیل~ها:

* هزینه~اش قابل پیش~بینی است.
* هر وقت خواستید می~توانید بزرگ~ترش کنید.
* پشتیبان~گیری ساده است:

      cp shop.db backup.db

اگر سؤالی دارید بپرسید.`);

const farsiLetter = written(`پیش~نویس نامه آماده است:

---

**موضوع:** تحویل سفارش شما در روز جمعه

سرکار خانم رحیمی عزیز،

از سفارش شما سپاسگزاریم. می~توانیم **جمعه بین ساعت ۱۰ تا ۱۲** گل~ها را تحویل دهیم.
اگر کسی در منزل نباشد، پیک با شماره~ای که داده~اید تماس می~گیرد.

با احترام  
گل~فروشی

---

دو نکته:

1. قول تعویض رایگان ندادم، چون در صفحه~ی قوانین شما چنین چیزی نیست.
2. زیر نامه نامی ننوشتم.`);

const farsiHealth = written(`## چند عادت برای خواب بهتر

### قبل از خواب

- نور صفحه~ها را از یک ساعت پیش کم کنید.
- قهوه را بعد از ظهر ننوشید.
- اتاق خنک و تاریک باشد.

### در طول روز

1. صبح~ها زیر نور آفتاب قدم بزنید.
2. هر روز سر یک ساعت بیدار شوید، _حتی آخر هفته_.
3. چرت روزانه کوتاه باشد.

> اگر بیش از سه هفته خوب نخوابیدید، با پزشک صحبت کنید.

این~ها توصیه~ی عمومی است و جای نظر پزشک را نمی~گیرد.`);

const mixedInstall = written(`برای نصب، اول \`npm install\` را اجرا کنید و بعد سرور را روشن کنید.

## مراحل

1. نسخه~ی Node.js باید 22 باشد.
2. فایل \`.env\` را از روی \`.env.example\` بسازید.
3. دستور زیر را بزنید:

   \`\`\`bash
   npm run serve -- --port 4173
   \`\`\`

4. آدرس http://127.0.0.1:4173 را باز کنید.

React و TypeScript از قبل نصب شده~اند؛ لازم نیست کاری بکنید.

خطای \`EADDRINUSE\` یعنی درگاه اشغال است. فایل packages/shop/src/server/start-server.ts تنظیم آن را دارد.`);

const mixedEnglish = written(`The Persian label on the button reads «افزودن به سبد خرید» and it is too long for
a phone. Two shorter choices:

- **خرید** means "buy". It is the shortest.
- **افزودن** means "add".

I would take the second, because "خرید" sounds as if the money is taken at
once. The word for the cart itself, سبد, can stay.

| Key | English | فارسی |
|-----|---------|-------|
| \`cart.add\` | Add | افزودن |
| \`cart.empty\` | Your cart is empty. | سبد خرید شما خالی است. |

سلام! This line begins in Persian but the rest of it is an English sentence that
should still read from left to right.`);

const mixedReview = written(`کد را دیدم. دو مشکل دارد:

1. تابع \`cartTotal\` مالیات را **دو بار** حساب می~کند.
2. کتابخانه~ی React Testing Library در فایل \`package.json\` نیست.

پیشنهاد:

\`\`\`ts
const total = subtotal * (1 + tax);
\`\`\`

After this change, run the tests again. اگر سبز شد، من commit می~کنم.`);

const mixedSymbols = written(`زبان C++ و C# با هم فرق دارند، و .NET فقط یکی از آن~هاست.

برای دیدن نسخه از --version استفاده کنید. مسیر برنامه /usr/local/bin/node است.

- فایل~ها در ~/projects/shop قرار دارند.
- نسخه 2.0.1 منتشر شد (beta).`);

const long = Array.from({ length: 12 }, (_, at) => `## Part ${String(at + 1)}: what to check

The work in this part is small but easy to get wrong. Read it once before you
start, and keep the list at hand.

- Check that the totals agree with **yesterday's** report.
- Check that no order is *waiting* for more than a day.
  - If one is, write to the customer.
  - If two are, look at the delivery service first.

\`\`\`sql
SELECT id, total FROM orders WHERE day = ${String(at + 1)};
\`\`\``).join("\n\n");

const nested = `- Front end
  - Pages
    1. Home
    2. Cart
       \`\`\`tsx
       export const Cart = () => (
         <ul>
           <li>one</li>
         </ul>
       );
       \`\`\`
    3. Checkout

  - Components

- Back end

  The back end has one job:
  to keep the orders.

  > And to keep them safe.`;

const links = `Sources I used:

1. [Anthropic's documentation](https://docs.anthropic.com/en/docs/overview "Overview")
2. <https://nodejs.org/api/fs.html>
3. https://developer.mozilla.org/en-US/docs/Web/CSS/overflow-wrap
4. The [MDN page on direction][dir], which is short.

[dir]: https://developer.mozilla.org/en-US/docs/Web/CSS/direction

An address in angle brackets such as <support@example.com> is not a web page, and
<b>this is not bold</b>.`;

export const ANSWERS: Readonly<Record<string, string>> = { plan, compare, debugging, recipe, email, ports: shell, review, math, explain, steps, farsiPlan, farsiTable, farsiLetter, farsiHealth, mixedInstall, mixedEnglish, mixedReview, mixedSymbols, long, nested: `${nested}\n\n${links}` };
