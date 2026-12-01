// Pixel-art desktop pets. Each frame is an array of rows; every character indexes
// into `palette` (space / '.' = transparent). Sprites face RIGHT; the renderer
// mirrors them when walking left. Kept tiny and blocky on purpose — reads by
// silhouette + colour at 3–4× scale, old-school video-game style.

import { COCKER_IMAGE, COCKER_WH } from './cockerImage'

export interface PetSprite {
  id: string
  name: string
  palette: Record<string, string>
  /** Char-grid frames (blocky pets). Omitted when `image` is set. */
  frames?: { idle: string[]; walkA: string[]; walkB: string[] }
  /** A real image sprite (data URL); takes precedence over `frames`. */
  image?: string
  imageWH?: { w: number; h: number }
}

// chocolate cocker spaniel — a real traced image sprite (head + big floppy ears),
// recoloured to chocolate. Bobs as it moves.
const cocker: PetSprite = {
  id: 'cocker',
  name: 'Cocker Spaniel',
  palette: {},
  image: COCKER_IMAGE,
  imageWH: COCKER_WH
}

// orange tabby cat — pointy ears, curled tail
const cat: PetSprite = {
  id: 'cat',
  name: 'Cat',
  palette: { o: '#e08e3c', d: '#a95f1e', p: '#ffd9c0', k: '#1a0f08', g: '#6cc36c' },
  frames: {
    idle: [
      'o...o.......d',
      'oo.oo......dd',
      'ooooo....oood',
      '.oooooooooodk',
      '.ooooooooooog',
      '.ooooooooopp.',
      '.o..oo..oo...',
      '.o..oo..oo...'
    ],
    walkA: [
      'o...o.......d',
      'oo.oo......dd',
      'ooooo....oood',
      '.oooooooooodk',
      '.ooooooooooog',
      '.ooooooooopp.',
      'o...oo...o...',
      '.o...o..o.o..'
    ],
    walkB: [
      'o...o.......d',
      'oo.oo......dd',
      'ooooo....oood',
      '.oooooooooodk',
      '.ooooooooooog',
      '.ooooooooopp.',
      '..o..oo..oo..',
      '.o.o.o..o..o.'
    ]
  }
}

// green slime — bounces instead of stepping
const slime: PetSprite = {
  id: 'slime',
  name: 'Slime',
  palette: { g: '#5bd06a', d: '#33a047', k: '#123', w: '#eafff0' },
  frames: {
    idle: [
      '...gggg...',
      '..gggggg..',
      '.gwggggwg.',
      '.gkggggkg.',
      'gggggggggg',
      'gdggggggdg',
      '.dddddddd.'
    ],
    walkA: [
      '..........',
      '...gggg...',
      '..gwggwg..',
      '.gkggggkg.',
      'gggggggggg',
      'gggggggggg',
      'gdddddddgd'
    ],
    walkB: [
      '...gggg...',
      '..gggggg..',
      '.gwggggwg.',
      'gkgggggkgg',
      'gggggggggg',
      'gdggggggdg',
      'd.dddddd.d'
    ]
  }
}

// little robot — blocky, antenna, tread feet
const robot: PetSprite = {
  id: 'robot',
  name: 'Robot',
  palette: { s: '#9aa4b2', d: '#5b6472', c: '#4fd0e0', k: '#1a2030', y: '#ffd24a' },
  frames: {
    idle: [
      '.....y....',
      '.....d....',
      '.ssssssss.',
      '.scccccds.',
      '.sckcckds.',
      '.ssssssss.',
      '.sdssssds.',
      '.dd....dd.'
    ],
    walkA: [
      '....y.....',
      '.....d....',
      '.ssssssss.',
      '.scccccds.',
      '.sckcckds.',
      '.ssssssss.',
      '.sdssssds.',
      'dd......dd'
    ],
    walkB: [
      '......y...',
      '.....d....',
      '.ssssssss.',
      '.scccccds.',
      '.sckcckds.',
      '.ssssssss.',
      '.sdssssds.',
      '.dd.dd.dd.'
    ]
  }
}

// yellow duck — orange beak
const duck: PetSprite = {
  id: 'duck',
  name: 'Duck',
  palette: { y: '#ffd54a', d: '#e0a92e', o: '#f27f2a', k: '#1a0f08' },
  frames: {
    idle: [
      '........yy..',
      '.......yyyy.',
      '......yyyyk.',
      'yyyy..yyyyoo',
      'yyyyyyyyyyoo',
      'yyyyyyyyyd..',
      '.yyyyyyyd...',
      '..o..o......'
    ],
    walkA: [
      '........yy..',
      '.......yyyy.',
      '......yyyyk.',
      'yyyy..yyyyoo',
      'yyyyyyyyyyoo',
      'yyyyyyyyyd..',
      '.yyyyyyyd...',
      '.o.....o....'
    ],
    walkB: [
      '........yy..',
      '.......yyyy.',
      '......yyyyk.',
      'yyyy..yyyyoo',
      'yyyyyyyyyyoo',
      'yyyyyyyyyd..',
      '.yyyyyyyd...',
      '...o.o......'
    ]
  }
}

export const PETS: PetSprite[] = [cocker, cat, slime, robot, duck]
export const petById = (id: string): PetSprite => PETS.find((p) => p.id === id) ?? cocker
