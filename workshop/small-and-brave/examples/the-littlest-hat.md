# Example: The Littlest Hat

**Status:** approved by the owner on 2026-12-31, and its 20-page version on 2027-01-01. Hand-written by Claude from the owner's idea.

- **The owner's idea:** parents bring their baby home for the first time, excited about everything the baby might grow up to be. Parents can ask for a few professions or themes. Inspired by the spirit of Oh, the Places You'll Go!
- **For:** newborns and babies, read aloud by the people who brought them home
- **Trait:** Being loved just as you are (shown, never said)
- **Make-believe:** 2 (a real drive home, with daydreams in the pictures)
- **Voice:** Big-hearted adventures, talking straight to the baby as "you"
- **People:** Rosie, Mama and Daddy stand in for the real family

## The Story

Grown from the approved 16 pages to 20 on 2027-01-01, at the owner's request. Pages 7 and 8 are new, approved by the owner the same day. Pages 16 to 19 were two pages. On page 18 the list names the two new guesses. Every other word is as approved.

1. Before you came home, Daddy put up a long row of hooks by the front door. He hung up Mama's hat, and then his own. "That's a lot of hooks," said Mama.
2. Then came the day to bring you home. It was a chilly one, and Mama pulled a little green hat down over your ears. It was no bigger than a teacup.
3. Daddy buckled you into your car seat. He checked the buckles, and then he checked them again. Mama climbed in the back, right beside you.
4. Daddy drove you home very, very slowly. A bus went past you. A bicycle went past you. Then a duck went past you, and the duck was walking.
5. **(Maybe page)** At the first red light, you gave a great big yawn with a tiny squeak at the end. "Did you hear that?" whispered Mama. "Maybe you'll be a singer, in a hat that sparkles."
6. **(Maybe page)** At the second red light, you sneezed. "Maybe you'll be a baker," said Daddy, "in a big puffy hat, with flour all over the kitchen."
7. **(Maybe page)** Past the park, you smacked your lips, twice. "Maybe you'll grow strawberries," said Mama, "enough for the whole street."
8. **(Maybe page)** At the stop sign, you let out a long, long sigh. "Maybe you'll be a writer," said Daddy, "and put that duck in a book."
9. **(Maybe page)** On the bridge, one tiny hand popped out and waved at the river. "Maybe you'll be a sea captain," said Mama, "and say good morning to the whales."
10. **(Maybe page)** On the way up the hill, you opened one eye and looked at the sky. "Maybe you'll go all the way to the moon," said Mama. "You'll call us when you get there," said Daddy.
11. From the top of the hill, they could see the river and the train tracks and about a hundred things they wanted to show you. You had gone back to sleep.
12. At the bottom of the hill, you woke up and cried. It was a small cry at first. Then it was not small at all, and Daddy pulled over.
13. Daddy sang the only song he could think of, which was about a bus. Mama helped with the parts he forgot. You cried right through it. You were brand new at this, and so were they.
14. Mama held out one finger. Your whole hand went around it and held on tight. And then it was quiet.
15. Mama left her finger right where it was, over the train tracks and down your own street and all the way home. The duck was already there, sitting on the step.
16. Daddy carried you through the front door for the very first time, right past the long row of hooks.
17. Inside it was warm, and Mama lifted off your little green hat.
18. There was no singer under it, and no baker, and no strawberries, and no writer, and no captain, and nobody back from the moon. "So who is this?" whispered Mama.
19. Daddy knew that one. "This is Rosie," he said.
20. Daddy hung your little green hat on the hook next to his. There was still a whole row of empty hooks, and no hurry at all.

## How Parents Ask for Their Own Dreams

The six maybe pages (5 to 10) are the ones that change. When a parent makes the book, one question appears: **"What do you dream about for your baby?"** They pick from a few choices or type their own, up to six. The story fills any they leave empty with the ones above.

Each maybe page has the same three parts: a small thing a newborn really does, a "maybe", and one funny or tender detail. Jobs and themes both work:

- **Vet:** At the stop sign, you made a noise like a very small goat. "Maybe you'll be a vet," said Daddy, "and know what every animal is trying to say."
- **Firefighter:** The light turned green, and you let out one loud squawk. "Maybe you'll be a firefighter," said Daddy. "You already have the siren."
- **Teacher:** You looked at Mama and did not blink. "Maybe you'll be a teacher," said Mama, and she sat up a little straighter.
- **Kindness:** You held on to the end of Mama's sleeve. "Maybe you'll be the one who saves a seat for the new kid," said Mama.
- **Travel:** A train went by, and both your feet kicked. "Maybe you'll go everywhere there is," said Daddy, "and send us a postcard from each one."

Page 18 always names what the family chose. A guess is always a "maybe", never a promise.

## The Pictures

- On each maybe page the little green hat turns into another hat: sparkly, puffy, a captain's hat, silver with a gold star. Nothing in the words points it out.
- The baby stays a baby. We never guess what the child will look like grown up.
- In every daydream a grown-up holds the baby, head supported and face clear. The baby never sits up or holds anything, and no hat covers the face.
- In the car, the seat is in the back and faces backward, with snug straps and no coat, blanket or toy around the baby. When the car pulls over, the baby stays buckled.
- The car is always whole. The first sample showed it cut open from the side, with the baby facing forward and Mama in a row of her own, so each picture with the baby in the car now takes one of two views (`lib/books/car.ts`): from the rear window looking forward, or through the open back door while it is parked. On pages 4, 11 and 15 the bus, the duck, the town and home show through the windows.
- **Why never from outside:** in 17 test pictures on 2027-01-01 ($0.57), the baby's seat came out the wrong way round in 6 of the 9 seen from outside, and in 2 of the 8 seen from inside or through the open door.
- **What works every time so far:** a picture of the empty back seat for the painter to copy. All 6 pages painted from one came out right ($0.25). It is not in the app yet: `workshop/story-reliability/PLAYBOOK.md`, first fix.
- In the back there is one seat: the baby's car seat, with Mama right next to it.
- Everyone stays in the car until they are home, so the baby is never alone in it.
- The green hat is plain and round on top. (A painter told "no pom-pom" paints one.)
- Indoors the hat comes off. From page 16 on the baby is in someone's arms, and page 19 is the one big clear picture of the baby's face.

## Family Parts

- **Two grown-ups, any two:** one drives, one sits beside the baby. The one who sits beside the baby is Mama here because she may have just given birth. A family can swap them.
- **One grown-up:** pages 13 to 15 change. "Mama pulled over and climbed in beside you." Then: "You held on to that finger until you were fast asleep. Mama drove the rest of the way even slower. The duck was already there, sitting on the step."
- **A brother or sister:** rides along and makes the same guess on pages 5, 6 and 9. "A dinosaur," said Oliver. On page 19, Oliver takes one more look. "Could still be a dinosaur."
- **The family dog:** waits by the front door, and sniffs the hat twice.

## What Comes From Oh the Places You'll Go and What Doesn't

- **Kept, in spirit only:** talking straight to "you", a big wide world ahead, a view from high up, one hard moment in the middle, and a cheerful send-off.
- **Left out on purpose:** its words, title, rhyme and bouncy beat, its made-up places, and its picture of a child in a yellow hat (ours is green).
- **Other books nearby:** A Wish for You (parents wondering about a child's future, in verse), the Future Baby board books (what a baby does now, matched to a job) and The Wonderful Things You Will Be. From what web searches show, none has the hat, the hooks, the slow drive or the name at the end. The books themselves were not read.

## A Taste in Rhyme

> At the first red light you opened wide
> and yawned a yawn with a squeak inside.
> "A singer!" said Mama. "Did you hear that?"
> And sparkles came out all over your hat.

> Then off came the hat, and the captain went too,
> the singer, the baker, the whole merry crew.
> "So who's this?" said Mama. And everyone knew.
> "It's Rosie," said Daddy. And Rosie was you.

Recommendation: keep it in prose. Every family brings a different name and different dreams, and a rhyme that fits Rosie and a baker will not fit Alexander and a marine biologist. Rhyme also brings it closer to the sound of the book that inspired it.

## Notes

- **Hospital, birth and looks are never mentioned,** so it also fits adoption and a baby who came home late.
- **The baby's name is said once in the story,** on page 19, right after the page turns.

## In the App

Built and put on the live site on 2026-12-31.

- **The words are kept, not rewritten.** Every book has the approved words with the family's own names in (`themes/littlest-hat.json`, `lib/books/approvedWords.ts`). The other stories are written fresh for each family. This one is not.
- **New words only where they are needed:** a family's own dreams, the sentence on page 18 that names them, and anything the parent types in the notes.
- **A dream the story already has** ("a baker") keeps its approved page. A fuller one ("a doctor who loves baking") gets a page of its own.
- **Pages for one grown-up** are Claude's words, not yet read by the owner: pages 1, 3, 5, 9, 10, 11, 13, 15 and 19 differ.
- **It needs a grown-up.** The form asks for one, and has room for five people besides the baby.
- **20 pages,** like the other books: 26 printed pages, with one patterned page near the end. It was 16 at first, a mistake in the draft, and ended with three extra pages.
- **A guess that was changed:** page 7 was first "Maybe you'll be a runner". A reader pointed out how that would feel to a family whose baby may not walk, so it became strawberries.
- **Tried with the real writer** on 2026-12-31, for two families: `../littlest-hat-real-run.md`. Its card pictures are painted too ($0.10).
- **Its sample book:** the owner made the first one on 2027-01-01. It has the old 16 pages, and its car pictures were wrong (see The Pictures), so it needs Start over on the Sample books page, for about $4.33 by the app's own estimate.
- **If the painter still turns the baby's seat round,** the picture check is asked to spot it, and that page is painted once more by itself.
- **Still to do:** give the app the back seat picture to copy. Then the owner starts the sample over, reads it and publishes it.
