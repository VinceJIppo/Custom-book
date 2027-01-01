/**
 * Built-in themes. To add one: drop a JSON file in this folder and import it
 * here. Every file is validated by ThemeConfigSchema at startup and in tests.
 */
import constructionCrew from "./construction-crew.json";
import dinosaurValley from "./dinosaur-valley.json";
import dragonKnight from "./dragon-knight.json";
import oceanDeep from "./ocean-deep.json";
import spaceExplorer from "./space-explorer.json";
import superheroSquad from "./superhero-squad.json";
import topsyTurvyTown from "./topsy-turvy-town.json";
import quietMeadow from "./quiet-meadow.json";
import wishingGarden from "./wishing-garden.json";
import sunnyClassroom from "./sunny-classroom.json";
import cottageHens from "./cottage-hens.json";
import mittenLine from "./mitten-line.json";
import firstBigSnow from "./first-big-snow.json";
import mistyWoods from "./misty-woods.json";
import lowTideShore from "./low-tide-shore.json";
import frostyWinterEvening from "./frosty-winter-evening.json";
import redRockLoop from "./red-rock-loop.json";
import breezyAutumnStreet from "./breezy-autumn-street.json";
import welcomeLittleOne from "./welcome-little-one.json";
import giantWhoFlippedTheBoard from "./giant-who-flipped-the-board.json";
import tellingTheMoon from "./telling-the-moon.json";
import bestSeatInTheHouse from "./best-seat-in-the-house.json";
import whereIsBigCup from "./where-is-big-cup.json";
import paddockByTheBrook from "./paddock-by-the-brook.json";
import pineconePond from "./pinecone-pond.json";
import plumtreeCastle from "./plumtree-castle.json";
import hearthlight from "./hearthlight.json";
import kettleLane from "./kettle-lane.json";
import littlestHat from "./littlest-hat.json";

export const BUILT_IN_THEME_FILES: Record<string, unknown> = {
  "construction-crew.json": constructionCrew,
  "dinosaur-valley.json": dinosaurValley,
  "dragon-knight.json": dragonKnight,
  "ocean-deep.json": oceanDeep,
  "space-explorer.json": spaceExplorer,
  "superhero-squad.json": superheroSquad,
  "topsy-turvy-town.json": topsyTurvyTown,
  "quiet-meadow.json": quietMeadow,
  "wishing-garden.json": wishingGarden,
  "sunny-classroom.json": sunnyClassroom,
  "cottage-hens.json": cottageHens,
  "mitten-line.json": mittenLine,
  "first-big-snow.json": firstBigSnow,
  "misty-woods.json": mistyWoods,
  "low-tide-shore.json": lowTideShore,
  "frosty-winter-evening.json": frostyWinterEvening,
  "red-rock-loop.json": redRockLoop,
  "breezy-autumn-street.json": breezyAutumnStreet,
  "welcome-little-one.json": welcomeLittleOne,
  "giant-who-flipped-the-board.json": giantWhoFlippedTheBoard,
  "telling-the-moon.json": tellingTheMoon,
  "best-seat-in-the-house.json": bestSeatInTheHouse,
  "where-is-big-cup.json": whereIsBigCup,
  "paddock-by-the-brook.json": paddockByTheBrook,
  "pinecone-pond.json": pineconePond,
  "plumtree-castle.json": plumtreeCastle,
  "hearthlight.json": hearthlight,
  "kettle-lane.json": kettleLane,
  "littlest-hat.json": littlestHat,
};
