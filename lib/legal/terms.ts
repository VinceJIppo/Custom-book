/**
 * The Terms of service, modeled on Lulu's terms as our print partner: the customer is responsible for content, Lulu for print quality.
 * A draft for legal review. The owner chose the claim windows, dispute terms and liability cap (December 16, 2026).
 * Section 13's numbers must match PICTURE_CHANGES_PER_BOOK and STORY_REWRITES_PER_BOOK (tests/legal-pages.test.ts checks). [CONTACT EMAIL] stays here as it is: the page
 * fills it from the SUPPORT_EMAIL setting when it is shown (app/terms/page.tsx), and shows the bracket while that setting is empty.
 */
import { LOOK_OVER_HOURS, REMINDER_HOURS } from "../books/lookOver";
import type { LegalPage } from "./types";

export const TERMS: LegalPage = {
  "title": "Terms of service",
  "description": "The terms for making and ordering a StoryStar book: your photos and words, stories made with AI, printing and shipping by Lulu, cancelling and refunds.",
  "lede": "These terms explain how StoryStar works when you make a book and when you order one. In short, you are responsible for the photos and words you give us and for the story and pictures you approve for print. Lulu, our print partner, is responsible for the quality of the printing, and we deal with Lulu for you if something goes wrong. These terms take effect on December 1, 2026.",
  "short": [
    "StoryStar is for grown-ups 18 and older. You make the book, and your child enjoys it with you.",
    "You are responsible for the photos, names and words you give us, and for the story and pictures you approve for print. Please check every page, name and spelling before you order.",
    "Stories and pictures are made with AI. Your child's character is drawn from your photos, but we can't promise a perfect likeness.",
    "Lulu, our print partner, prints and ships every book and is responsible for print quality. If a book arrives damaged or misprinted, tell us within 21 days of the date it shipped. If it never arrives, tell us within 45 days of that date. We take it up with Lulu for you.",
    "You may see the cover and first pages of a book before you buy it, and we make the whole book once you have. You can cancel for a full refund until you approve the words and we paint the rest of the pictures. After that it is made for one child, so we can't take returns or give refunds if you change your mind. Your rights under the law still apply.",
    `You have ${LOOK_OVER_HOURS} hours to look over your finished book, change it and approve it. If you don't approve it in that time, we print it as it is.`,
    "We never use your photos or your books for marketing, examples or training."
  ],
  "sections": [
    {
      "id": "who-we-are-and-what-these-terms-cover",
      "heading": "1. Who we are and what these terms cover",
      "paragraphs": [
        "StoryStar is run by LCI Ventures, LLC, an Arizona limited liability company at 4224 E Sells Dr, Phoenix, AZ 85018 (\"StoryStar\", \"we\" or \"us\"). These terms cover the StoryStar website and app, the books you make with it and the printed books you order.",
        "By creating an account or placing an order, you agree to these terms. If you don't agree, please don't use StoryStar.",
        "Some parts of these terms follow the rules of the companies that help us, especially Lulu, which prints and ships every book.",
        "If you live somewhere whose consumer laws give you rights that a contract can't take away, nothing in these terms takes those rights away."
      ],
      "bullets": []
    },
    {
      "id": "who-can-use-storystar",
      "heading": "2. Who can use StoryStar",
      "paragraphs": [
        "StoryStar is for parents and family grown-ups. You must be 18 or older to create an account, and we ask you to confirm this when you join. Children can't have accounts. You make the book and share it with them.",
        "You may upload photos of a child only if you are that child's parent or legal guardian, or you have their parent's or guardian's permission. You may upload photos of a grown-up only if they are you or they have given you permission. We ask you to confirm this for each person you add, or once for everyone you add when you add your family from photos. For anyone other than you and your own child, please get that permission in writing, such as a text or email, and be ready to show it if we or Lulu ask.",
        "StoryStar is for making books for yourself, your family and your friends. You may not use it to make books for sale or to run a business unless we agree in writing."
      ],
      "bullets": []
    },
    {
      "id": "your-account-and-approval",
      "heading": "3. Your account and approval",
      "paragraphs": [
        "You sign in with a link we email you. Anyone who can open your email can sign in to your account, so keep your email secure. Tell us at [CONTACT EMAIL] if you think someone else has used your account.",
        "Please give us accurate details and keep them up to date. You are responsible for what happens in your account.",
        "We may review new accounts before they can make anything that costs money. While your account is waiting for approval, you will see a note saying so. We may approve or decline an account at our discretion, and we will email you when your account is approved."
      ],
      "bullets": []
    },
    {
      "id": "your-photos-and-words",
      "heading": "4. Your photos and words",
      "paragraphs": [
        "You keep ownership of everything you give us: photos, names, details about your child, dedications and any words or ideas you type. In these terms we call all of that \"your materials\".",
        "Apart from the automatic checks described in these terms, neither we nor Lulu check your book for spelling, accuracy or likeness. Lulu's terms say it does not accept responsibility for spelling, grammar, factual errors, image quality or a book's design, and we don't accept that responsibility for anything in a book you approved either.",
        "Please keep your own copies of your photos. By default, original photos are deleted once you approve a character, as our [privacy policy](/privacy) explains.",
        "You are responsible for your materials, and for the story and pictures you approve for print. That means you promise that:"
      ],
      "bullets": [
        "you have the right to use every photo and every word you give us, and none of it copies someone else's work",
        "every person in your photos is you, your own child or someone who has given you permission, with a parent's or guardian's permission for anyone under 18",
        "your materials are lawful and suitable for a picture book for young children",
        "the names, spellings, dates and words in your book are the ones you want printed"
      ]
    },
    {
      "id": "the-license-you-give-us",
      "heading": "5. The license you give us",
      "paragraphs": [
        "To make and deliver your book, we need your permission to use your materials. We will never use your photos, characters or books for marketing, for the examples on our site or to train AI, and we don't sell them.",
        "You give StoryStar a worldwide, nonexclusive and royalty free license (we don't pay for it, and you can still use your materials however you like) to store, copy, resize, reformat and use your materials, and the stories and pictures made from them, only for the purposes listed below. The companies listed in section 16 may do the same on our behalf, for those purposes only.",
        "This license ends when you delete your materials or your account, except for books already printed, order records we must keep, and backup copies that roll off over time as our [privacy policy](/privacy) describes.",
        "The purposes are to:"
      ],
      "bullets": [
        "run StoryStar for you, show your books to you and show a book you send as a digital gift to anyone who has its link",
        "write your story and draw your child's character, the pages and the cover",
        "make print files and have your book printed and shipped",
        "check for safety, misuse and legal problems, and keep the records the law requires",
        "help you when you contact us"
      ]
    },
    {
      "id": "stories-and-pictures-made-with-ai",
      "heading": "6. Stories and pictures made with AI",
      "paragraphs": [
        "StoryStar uses AI to write your story and draw the pictures. Claude, from Anthropic, writes and checks the words, and checks each photo you upload: for a person, that one face is clear, and for a family pet, that one animal is clear and no person is in it. Google's Gemini draws your child's character from your photos, then draws every page and the cover from that character. A newborn baby is drawn from the description you choose instead of a photo, and grown-ups and pets you add are drawn the same way as a child, from their photos or your description.",
        "When you add your family from photos, software in your browser finds the faces and dogs in the photos you choose, on your own phone or computer, and you tap who is who. It never recognizes anyone or compares one face with another. Only the photos cut out for the people and dogs you add are sent to us, and each one is checked and drawn like a photo you upload. A face you mark as a newborn baby is never cut out or sent. If a photo of that face was already sent before you marked it as a baby, we delete that photo. Our [privacy policy](/privacy#family-photos) explains each step and how long the photos are kept.",
        "Because you can see every page before it is printed, you decide what gets printed. If a page isn't right, change it before the book goes to the printer. AI can surprise you. Please know that:"
      ],
      "bullets": [
        "The character is an illustration based on your photos (or, for a newborn, on your description), not a photo. We can't promise it will look exactly like your child, your family or your pet, or exactly the same on every page.",
        "Pictures can have odd details, such as an extra finger, a muddled background or a scene that doesn't quite match the words. The app checks pictures for some of these problems, but it can't catch them all.",
        "Stories can contain mistakes or lines you don't like. You can change the story before we paint the whole book, and change words and redraw pictures afterwards.",
        "Every book comes with a set number of picture changes and rewrites, as section 13 explains.",
        "Pictures drawn by Google's Gemini carry an invisible SynthID watermark that marks them as made with AI."
      ]
    },
    {
      "id": "what-you-may-not-make",
      "heading": "7. What you may not make",
      "paragraphs": [
        "StoryStar makes gentle picture books for young children. We check the words you type automatically and may ask you to change them. We, Lulu and our AI providers may refuse to write, draw or print anything that breaks these rules or their own policies, and we may remove it and suspend or close your account. If an order is refused for breaking these rules, we may cancel it. We will then refund what you paid, less any costs we have already paid and can't get back.",
        "You may not use StoryStar to:"
      ],
      "bullets": [
        "upload photos of anyone without the permission described in section 2",
        "include sexual material, violence or weapons used against anyone, drugs or alcohol, hate or slurs, self harm, frightening horror or insults aimed at a child",
        "harm, exploit or endanger a child in any way",
        "include private details such as a home address, phone number or school name",
        "copy characters, brands, artwork or writing that belong to someone else, or use a celebrity's name or image",
        "pretend to be someone else, or mislead anyone about who made a book",
        "try to make the app produce something other than a children's book, or get around its checks or limits",
        "copy, scrape, overload or take apart the site or app, or use bots or scripts to access it",
        "make books to sell, or resell StoryStar itself, unless we agree in writing",
        "break any law"
      ]
    },
    {
      "id": "checking-your-book-before-you-order",
      "heading": "8. Checking your book before it is printed",
      "paragraphs": [
        "You are your book's final proofreader. Before we paint the whole book, you read and approve the story. If you saw its cover and first pages before you bought it, they go into the book as you saw them unless you change them. After the pictures are drawn, you can review every page and the cover, change words and redraw pictures.",
        `When a book you bought is finished, we email you and you have ${LOOK_OVER_HOURS} hours to look it over, change it and approve it for printing. We remind you by email about ${REMINDER_HOURS} hours before the time is up. If you haven't approved it by then, we send it to Lulu as it is, and that counts as your approval. Asking for changes doesn't start the ${LOOK_OVER_HOURS} hours again. If a picture is still being painted when the time is up, we wait for it and then send the book. If a change you asked for fails on our side, we tell you and you have ${REMINDER_HOURS} more hours. If you've written to us about the book through our contact page, we answer you before it is printed.`,
        "When you approve the finished book for printing, or order another copy of it, you confirm that it is ready to print as it is. Lulu prints your book exactly as the print files show it. Neither we nor Lulu can fix a mistake in a book after you approve it for printing, and mistakes that were in the book you approved aren't covered by section 11 or our refund rules. You can fix the book and order a new copy at the normal price.",
        "We check your print files with Lulu before they are printed. This catches most technical file problems, but not spelling or picture mistakes.",
        "Before you approve the book, please check:"
      ],
      "bullets": [
        "every name and spelling, including the dedication and the cover",
        "every page of words",
        "every picture, including faces, hands and backgrounds",
        "the shipping address, the phone number and the shipping option you chose (check these before you pay)"
      ]
    },
    {
      "id": "ordering-and-paying",
      "heading": "9. Ordering and paying",
      "paragraphs": [
        "You choose a story, and we may show you the cover and first pages of your book before you decide to buy it. When you buy the book, we write it for you, you read it and approve the words, and we paint the pictures. The price covers all of that and one printed hardcover. When you approve the finished book, or the time to look it over is up (see section 8), we send it to Lulu. You can order more copies of a finished book at any time.",
        "Prices are in US dollars. At checkout you see a line for your book and a line for shipping. Any tax the printer charges is included. The shipping price is the rate Lulu quotes for your address and the option you choose. Our [Shipping page](/shipping) explains the options.",
        "Prices can change until you pay. We work out the final price again when you go to pay, and the amount on the payment page is the amount you pay. If the shipping option you chose is no longer offered for your address, we will ask you to choose again.",
        "Payment is handled by Stripe on its own secure page. You enter your card details with Stripe, and we never see your full card number. The payment page stays open for one hour. If you leave it or cancel, nothing is charged.",
        "We sometimes give out coupons. A coupon works once for each account, until it expires, runs out or we turn it off. It comes off the price before you pay, has no cash value and can't be sold. If it covers the whole price, there is nothing to pay and your order is accepted when you place it.",
        "Your order is accepted when your payment goes through, and we then email you a confirmation. If we make an obvious mistake in a price, or we can't print or ship your order, we may cancel it and refund you in full.",
        "Checkout prices may not include import duties or customs fees that a destination country charges when a book crosses a border. The person receiving the book is responsible for those."
      ],
      "bullets": []
    },
    {
      "id": "printing-and-shipping-by-lulu",
      "heading": "10. Printing and shipping by Lulu",
      "paragraphs": [
        "Every StoryStar book is printed, bound, packed and shipped by Lulu Press, Inc. (\"Lulu\"), our print partner. Lulu prints each book to order after you approve it or the time to look it over is up, at the print site it chooses, and sends each order to one address. We can't choose the print site or the carrier.",
        "Shipping options, prices and estimated arrival dates come from Lulu for your address. When you buy a book we still have to make, checkout shows how many business days each option should take instead of dates, because they count from the day the book goes to Lulu. Arrival dates are estimates from Lulu and its carriers, not guarantees, and busy seasons such as the holidays can be slower. Our [Shipping page](/shipping) explains the options, how long printing takes and where we ship. We ship only to the countries offered at checkout, and not every option is available for every address.",
        "You are responsible for giving a complete and correct address and a phone number, which the carrier needs for delivery. If Lulu suggests a corrected address, check it before you pay. We usually can't change an address after the book goes to Lulu, and books sent to an address you entered wrongly aren't covered by section 11. If you send a book to someone else, you confirm that you may give us their name, address and phone number for delivery.",
        "We email you when your order is confirmed and when it ships, with tracking when the shipping option has it. Your order page shows its progress, the carrier, the tracking number and the estimated arrival date. Some carriers don't report delivery, so an order can still show as shipped after it arrives.",
        "Gift notes stay with your order on StoryStar. Lulu can't put notes in the box, and its packing slip shows the book title, the recipient's name and address and the order number, with no prices. To have a message printed inside the book, edit its dedication page.",
        "As its terms allow, Lulu may print a small barcode, an identifying number or required legal details on part of the back cover or the last pages. During paper shortages Lulu may use a similar paper.",
        "Lulu may refuse to print a book that breaks its rules or has a file problem. If that happens, we will tell you what went wrong. If it can be fixed, you can fix it and send it to the printer again at no extra charge. If you would rather not, or it can't be fixed, we will refund the order in full. If it was refused for breaking the rules in section 7, section 7 applies instead.",
        "If we learn before your order ships that it won't ship in time to meet the arrival dates we gave you, we will tell you and give you a new estimate. You can then choose to cancel it for a full refund."
      ],
      "bullets": []
    },
    {
      "id": "printing-and-delivery-problems",
      "heading": "11. Printing and delivery problems",
      "paragraphs": [
        "You are responsible for what is in your book. Lulu is responsible for printing it well. If something goes wrong with the printing or the delivery, we deal with Lulu for you, so you only need to talk to us.",
        "This section is in addition to any rights you have under the law. It covers a book that:"
      ],
      "bullets": [
        "arrives damaged",
        "has a printing or binding defect, such as missing or out of order pages, smudged or streaked printing, a loose binding or colors well outside normal print variation",
        "is the wrong book or was packed incorrectly",
        "never arrives"
      ],
      "sub": [
        {
          "id": "how-to-make-a-claim",
          "heading": "How to make a claim",
          "paragraphs": [
            "For a damaged or faulty book, write to [CONTACT EMAIL] within 21 days of the date your order shipped. Your order page shows that date. We send your claim to Lulu, which reviews it under its own quality process and compares the printed book with the print file it was printed from, not with your screen or with another copy. Lulu doesn't accept returns and reviews claims from photos, so please keep the book and its box until you hear from us.",
            "If Lulu accepts the claim, it prints and sends a replacement copy at no charge to you. If Lulu accepts the claim but can't send a replacement, we will refund what you paid for that book. If Lulu declines a claim, we will tell you why. If you think the decision is wrong, send us clearer photos and we will ask Lulu to look again once. If Lulu declines again, we can't replace or refund that book.",
            "If your tracking stops moving, or your book hasn't arrived by the latest estimated date, tell us no later than 45 days after it shipped. Books sent by an untracked mail option can take up to 28 days, so we can treat them as lost only after that. Lulu decides on replacements for lost books, and for an untracked order it sends at most one. If tracking shows a book as delivered but you can't find it, please check with neighbors and the carrier first, then tell us.",
            "Please keep your StoryStar account until your book arrives and you have checked it. If you delete your account, we delete your print files and may not be able to arrange a replacement.",
            "Please include with your claim:"
          ],
          "bullets": [
            "your order number",
            "clear photos of the problem, taken with a phone or camera in good light rather than scanned, with one photo showing every affected copy if there are several",
            "for a wrong book, a photo of the packing slip"
          ]
        },
        {
          "id": "what-is-not-covered",
          "heading": "What is not covered",
          "paragraphs": [
            "Some problems are not printing or delivery faults, so section 11 does not cover:"
          ],
          "bullets": [
            "mistakes in the words, names, spellings or pictures of the book you approved, including how closely the character looks like your child",
            "blurry or low quality pictures that come from the photos you gave us",
            "normal print variation, such as colors that look a little different on paper than on your screen or from one copy to the next, and slight shifts in where words and pictures sit on the page",
            "delivery delays outside Lulu's control, and books sent to an address you entered wrongly",
            "damage or print claims made more than 21 days, or lost book claims made more than 45 days, after the order shipped"
          ]
        }
      ]
    },
    {
      "id": "cancellations-and-refunds",
      "heading": "12. Cancellations and refunds",
      "paragraphs": [
        "You can cancel a book you bought for a full refund until you approve its words. Write to us at [CONTACT EMAIL] or from our [contact page](/contact?topic=billing#help).",
        "Once you approve the words, we paint the rest of the pictures of one child, so we don't accept returns or give refunds if you change your mind. If the finished book still isn't right after you have used the changes that come with it, tell us before it goes to the printer and we will work with you to put it right.",
        "When you approve a finished book for printing, the time to look it over is up (see section 8), or you pay for another copy of one, it goes to Lulu right away, and Lulu starts printing after a short waiting period. From then on you can't cancel or change the order. The only exception to cancelling is an order that is running late, as section 10 explains. If you notice a mistake in the shipping address, write to us at [CONTACT EMAIL] straight away. Lulu can sometimes change the address before the book ships, but it can't promise to.",
        "If Lulu accepts a quality claim but can't send a replacement, we refund that book (see section 11).",
        "Refunds go back to the card you paid with, through Stripe, and your bank decides how long they take to appear. We refund what you paid. If you used a coupon, you can use it again as long as it hasn't expired or been turned off.",
        "When we refund a book we haven't finished, we stop working on it.",
        "We don't give refunds or reprints for mistakes in a book you approved. You can fix the book and order a new copy.",
        "We refund an order in full when:"
      ],
      "bullets": [
        "you cancel before you approve the words, as above",
        "we can't finish making the book",
        "we or Lulu cancel it before it is printed and you don't choose to send it again",
        "it can't be printed and you choose not to fix it and send it again (see section 10)",
        "it is delayed and you choose to cancel before it ships (see section 10)",
        "we made an obvious mistake in its price"
      ]
    },
    {
      "id": "changes-that-come-with-your-book",
      "heading": "13. Changes that come with your book",
      "paragraphs": [
        "Changing words yourself is always free. Some changes are made for you by AI, and a set number of those comes with every book:"
      ],
      "bullets": [
        "10 picture changes: each page or cover we draw again counts as one.",
        "1 switch to a new drawing: if you have someone in your book drawn again, we redraw every page they are on and the cover once, without using your picture changes.",
        "5 story rewrites: each time you ask us to rewrite the whole story or several pages counts as one.",
        "A change that fails on our side can be tried again. We may put limits on how much can be made in one day.",
        "Before you buy. You can have characters drawn, and we may show you the cover and first pages of a book, up to a set amount for each account. We may change those amounts, and we give smaller ones to a person who has had an account before. Seeing them doesn't mean you have to buy the book, and we may not always be able to offer them."
      ]
    },
    {
      "id": "deleting-or-closing-your-account",
      "heading": "14. Deleting or closing your account",
      "paragraphs": [
        "You can delete your account at any time from your [Account page](/account), by typing your email address to confirm. You can't delete it while a book you paid for or a print order is unfinished or a payment is still clearing, so that we can finish and deliver your order.",
        "Deleting your account straight away erases the profile and photos of every child, grown-up and pet, characters, books, pages, print files, custom themes, sign-in details and your email address. We keep records of paid orders (book title, recipient's name, shipping address and amount, without email or phone) for our accounts, plus a scrambled one-way copy of your email address so the free drawings aren't given twice. Stripe and Lulu keep their own records of payments and orders. Our [privacy policy](/privacy) has the details.",
        "We may suspend or close your account, or refuse an order, if you break these terms, if the law requires it, or to protect children, other people or StoryStar. Where it is reasonable, we will tell you why first. If we stop offering StoryStar, or close your account when you haven't broken these terms, we will finish or refund any paid order."
      ],
      "bullets": []
    },
    {
      "id": "privacy-and-children",
      "heading": "15. Privacy and children",
      "paragraphs": [
        "Our [privacy policy](/privacy) explains where your photos go, who sees them and how to delete them, and how we handle the rest of your information, such as your email address and shipping details.",
        "In short: original photos are deleted by default once you approve a character, Lulu never receives the photos you upload to make a book (only photos you attach to a damage claim), and we never use your photos or books for marketing, examples or training.",
        "StoryStar is a service for grown-ups. We don't knowingly collect information from children, and children can't create accounts. If we learn that an account belongs to someone under 18, we will close it. Please share only what the story needs about your child, and leave out private details such as addresses and school names.",
        "When you order, you agree that we may send Lulu the details it needs to print and deliver your book, as listed in section 16."
      ],
      "bullets": []
    },
    {
      "id": "the-companies-we-work-with",
      "heading": "16. The companies we work with",
      "paragraphs": [
        "We use a small number of companies to make and deliver your book. Each one uses your information to provide its service to us, under its own terms and privacy policy, and we pass along only what each one needs.",
        "Messages you send from our Contact us page, and emails you send to [CONTACT EMAIL], also arrive in our support inbox. Our [privacy policy](/privacy) says how long we keep them.",
        "We may change these companies or add new ones. When we do, we will update this list, and we will tell you before any change in who receives your photos."
      ],
      "bullets": [],
      "table": {
        "columns": [
          "Company",
          "What they do for us",
          "What they receive"
        ],
        "rows": [
          [
            "Lulu (Lulu Press, Inc.)",
            "Prints, binds, packs and ships your book, and reviews the quality claims we send",
            "The finished book files, the book title, an order number, a contact email for the order (which may be your email address), and the recipient's name, address, phone number and any delivery email you give. Never the photos you upload to make a book; for a damage or misprint claim, only your description of the problem, the order and tracking details and the photos you attach."
          ],
          [
            "Stripe",
            "Takes payment on its own secure page and handles refunds",
            "The order amount, the book title, the recipient's name and your email address. Card details you enter go to Stripe, not to us."
          ],
          [
            "Anthropic (Claude)",
            "Writes the story, checks each photo (one clear face, or for a pet one animal and no people), checks the words you type and checks pictures against the character",
            "Your photos for the photo check, the story details you give us, your approved character and the drawn pages"
          ],
          [
            "Google (Gemini API)",
            "Draws the characters of your child, grown-ups and pets, every page and the cover",
            "Your photos, to draw the character (and again each time you ask for a new drawing), or for a newborn only your description, then the approved character and the story text"
          ],
          [
            "Cloudflare (R2 storage, Turnstile and Email Routing)",
            "Keeps photos, pictures and print files in private encrypted storage, checks that people signing in, or writing to us without signing in, aren't bots, and forwards email sent to our contact address to our support inbox",
            "The files you upload and the files we make for you, your network address for the bot check, and the emails you send us, the copy of each Contact us message and, if you help us test StoryStar, the problems you report and your answers about the pictures, on their way to our support inbox"
          ],
          [
            "Render",
            "Runs our website and database",
            "Your account, book and order details"
          ],
          [
            "Resend",
            "Sends sign-in links and emails about your books and orders, and delivers Contact us messages and testers' reports to our support inbox",
            "Your email address, the emails we send you, the messages you send from our Contact us page and, if you help us test StoryStar, the problems you report and your answers about the pictures"
          ],
          [
            "Apple (iCloud Mail)",
            "Hosts our support inbox",
            "The emails you send us and a copy of each message you send from our Contact us page, with your email address and any name you give, but not its photos. If you help us test StoryStar, also the problems you report and your answers about the pictures, with your email address"
          ]
        ]
      }
    },
    {
      "id": "our-rights-and-your-book",
      "heading": "17. Our rights and your book",
      "paragraphs": [
        "StoryStar's name, logo, design and software, and our story worlds, base stories, themes, art style and templates, belong to us or to the companies we license them from. These terms don't give you any rights in them except to use StoryStar as these terms describe.",
        "Your own photos and words stay yours. As far as we have any rights in the story and pictures made for your book, we give you a personal and noncommercial right to keep, print, share and enjoy them with your family and friends, for as long as you like. You may give printed copies as gifts. You may not make copies to sell, or use the character or pictures for a business, without our written permission.",
        "Words and pictures made with AI may not be protected by copyright in some countries, so we can't promise that no one else will make something similar. Because every story is built from our story worlds, other families' books may share story ideas, scenes and words with yours.",
        "If you think something made with StoryStar uses your work or your likeness without permission, write to [CONTACT EMAIL] with the details and we will look into it."
      ],
      "bullets": []
    },
    {
      "id": "disclaimers",
      "heading": "18. Disclaimers",
      "paragraphs": [
        "We work hard to make StoryStar reliable, but we provide the site and app as they are and as available. To the fullest extent the law allows, we don't promise that StoryStar will always be available, free of errors or secure, that the AI will make exactly what you expect, or that a picture will look exactly like your child.",
        "Arrival dates are estimates from Lulu and its carriers, and colors on screen and on paper differ. Apart from the promises in these terms, and to the extent the law allows, we make no other promises or warranties about StoryStar or your book.",
        "Nothing in these terms limits a warranty or right that the law says can't be limited. Some places don't allow some of these disclaimers, so they may not apply to you."
      ],
      "bullets": []
    },
    {
      "id": "limits-on-our-liability",
      "heading": "19. Limits on our liability",
      "paragraphs": [
        "To the fullest extent the law allows, we are not liable for indirect, incidental, special or consequential losses, such as lost profits, lost data or a late book that misses a birthday.",
        "Our total liability for any claim about StoryStar or an order is limited to the greater of what you paid us for the order or service the claim is about and $100.",
        "These limits don't apply to liability that the law doesn't allow us to limit, such as liability for fraud, or for death or injury caused by our negligence."
      ],
      "bullets": []
    },
    {
      "id": "your-responsibility-for-claims",
      "heading": "20. Your responsibility for claims",
      "paragraphs": [
        "If someone makes a claim against StoryStar, Lulu or the other companies we work with because of your materials, a book you approved or your breaking these terms, you agree to cover the reasonable costs of that claim, including legal fees, to the extent the law allows. This includes a claim by someone pictured in a photo you uploaded without permission. We will tell you about the claim and let you take part in how it is handled."
      ],
      "bullets": []
    },
    {
      "id": "governing-law-and-disputes",
      "heading": "21. Governing law and disputes",
      "paragraphs": [
        "These terms are governed by the laws of Arizona and of the United States, without regard to conflict of law rules. If you live outside the United States, you may also have the protection of the consumer laws of the country where you live, and you may be able to bring a claim in your local courts.",
        "Talk to us first. Most problems can be solved quickly. Before starting a formal dispute, write to us at [CONTACT EMAIL] with your name, your order number if you have one, and what you would like us to do. We will try to resolve it within 60 days.",
        "Arbitration. If we can't resolve it, any dispute between you and StoryStar will be decided by binding individual arbitration run by the American Arbitration Association under its Consumer Arbitration Rules, in Maricopa County, Arizona, or by video call. That means a private arbitrator decides it instead of a judge or jury in court. Either of us may instead take a claim to small claims court if it qualifies.",
        "No group claims. You and StoryStar may each bring claims only on our own behalf, not as part of a class or group action.",
        "Opting out. You can opt out of arbitration by writing to [CONTACT EMAIL] or to LCI Ventures, LLC, 4224 E Sells Dr, Phoenix, AZ 85018 within 30 days of first agreeing to these terms. Include your name and the email address on your account, and say that you are opting out of arbitration. If you opt out, disputes go to the state or federal courts in Maricopa County, Arizona."
      ],
      "bullets": []
    },
    {
      "id": "changes-to-these-terms",
      "heading": "22. Changes to these terms",
      "paragraphs": [
        "We may update these terms as StoryStar, the law or our partners' terms change. We will post the new version here with its effective date. If a change is important, we will tell you by email or in the app at least 30 days before it takes effect.",
        "If you keep using StoryStar after a change takes effect, the new terms apply. If you don't agree, you can stop using StoryStar and delete your account. Changes never apply to an order you have already paid for."
      ],
      "bullets": []
    },
    {
      "id": "everything-else",
      "heading": "23. Everything else",
      "paragraphs": [],
      "bullets": [
        "Events outside our control. Neither we nor Lulu and its carriers are responsible for delays or failures caused by events beyond reasonable control, such as storms, disasters, strikes, supply shortages, outages or carrier problems.",
        "Ideas. If you send us suggestions, we may use them without owing you anything.",
        "Transfers. You can't transfer your account or these terms to someone else. We may transfer them if StoryStar is sold or reorganized, and your rights under these terms stay the same.",
        "The whole agreement. These terms and our [privacy policy](/privacy) are the whole agreement between you and us about StoryStar. Our [Shipping page](/shipping) explains how shipping works, and if it ever differs from these terms, these terms apply. If a court finds part of these terms unenforceable, the rest still applies. If we don't enforce a term straight away, we can still enforce it later.",
        "Notices. We may send you notices by email to the address on your account, or show them in the app."
      ]
    },
    {
      "id": "contact-us",
      "heading": "24. Contact us",
      "paragraphs": [
        "Questions about these terms, an order or a book? Write to us at [CONTACT EMAIL], or by post to LCI Ventures, LLC, 4224 E Sells Dr, Phoenix, AZ 85018."
      ],
      "bullets": []
    }
  ],
  "placeholders": [
    "[CONTACT EMAIL]"
  ]
};
