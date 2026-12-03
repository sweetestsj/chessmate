// Curated opening book (issue #37). Pure logic (no DOM, no engine): compiles verified UCI lines from START_FEN
// into Map<positionKey, { uci, san, note, openingId, openingLabel }> so transpositions match automatically.
import { parseFen, legalMoves, applyMove, positionKey, sanOf } from './san.js';
import { normalizeLang, t, translateOpeningNote } from './i18n.js';

export const OPENING_KEY = 'chessmate.opening';
export const DEFAULT_OPENING = 'any';
export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

const uciOf = (m) => (!m ? '' : typeof m === 'string' ? m : `${m.from || ''}${m.to || ''}${m.promotion || ''}`);

const RAW_OPENINGS = [
  {
    id: 'any',
    label: 'Any (Engine)',
    side: 'both',
    group: null,
    title: 'Let the engine and active Vibe choose every move',
    lines: [],
  },
  // ---- White openings / gambits ----
  {
    id: 'italian',
    label: 'Italian Game',
    side: 'w',
    group: 'White',
    title: '1. e4 e5 2. Nf3 Nc6 3. Bc4 — classic central control and quick kingside play',
    lines: [
      {
        moves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'f8c5', 'c2c3'],
        notes: [
          'Claim the centre and open lines for your bishop toward the Italian setup.',
          null,
          'Develop your knight with tempo against Black’s central e5 pawn.',
          null,
          'Aim your bishop at Black’s vulnerable f7 square and clear space to castle.',
          null,
          'Prepare d4 to build a strong central pawn duo against Black’s bishop.',
        ],
      },
      {
        moves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'g8f6', 'd2d3'],
        notes: [
          null,
          null,
          null,
          null,
          null,
          null,
          'Fortify e4 solidly so you can finish development before opening the centre.',
        ],
      },
      {
        moves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'f8e7', 'd2d4'],
        notes: [
          null,
          null,
          null,
          null,
          null,
          null,
          'Seize central space immediately against Black’s passive bishop development.',
        ],
      },
      {
        moves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'd7d6', 'c2c3'],
        notes: [
          null,
          null,
          null,
          null,
          null,
          null,
          'Support a timely d4 push while giving your bishop a safe retreat square.',
        ],
      },
      {
        moves: ['e2e4', 'e7e5', 'g1f3', 'd7d6', 'f1c4'],
        notes: [
          null,
          null,
          null,
          null,
          'Target f7 early against the Philidor and keep rapid castling ready.',
        ],
      },
      {
        moves: ['e2e4', 'e7e5', 'g1f3', 'g8f6', 'f3e5'],
        notes: [
          null,
          null,
          null,
          null,
          'Win the undefended e5 pawn while keeping active central development.',
        ],
      },
      // Transposition via 1...Nc6 2. Nf3 e5
      {
        moves: ['e2e4', 'b8c6', 'g1f3', 'e7e5', 'f1c4'],
        notes: [
          null,
          null,
          'Develop naturally toward the centre while keeping Italian plans ready.',
          null,
          null,
        ],
      },
    ],
  },
  {
    id: 'queens-gambit',
    label: "Queen's Gambit",
    side: 'w',
    group: 'White',
    title: "1. d4 d5 2. c4 — challenge Black's centre from the queenside flank",
    lines: [
      {
        moves: ['d2d4', 'd7d5', 'c2c4', 'e7e6', 'b1c3', 'g8f6', 'c1g5'],
        notes: [
          'Stake out central space with your queen’s pawn and control dark squares.',
          null,
          'Challenge Black’s d5 pawn from the flank to seize central control.',
          null,
          'Increase pressure on d5 while preparing natural kingside development.',
          null,
          'Pin the f6 knight to undermine Black’s hold on the central d5 square.',
        ],
      },
      {
        moves: ['d2d4', 'd7d5', 'c2c4', 'c7c6', 'g1f3', 'g8f6', 'b1c3'],
        notes: [
          null,
          null,
          null,
          null,
          'Develop cleanly and prevent e5 counterplay against the Slav structure.',
          null,
          'Pile pressure onto d5 while keeping your central pawn tension flexible.',
        ],
      },
      {
        moves: ['d2d4', 'd7d5', 'c2c4', 'd5c4', 'g1f3', 'g8f6', 'e2e3'],
        notes: [
          null,
          null,
          null,
          null,
          'Stop Black’s e5 break and prepare to win back the c4 pawn cleanly.',
          null,
          'Open the bishop diagonal to recapture c4 immediately and castle fast.',
        ],
      },
      {
        moves: ['d2d4', 'd7d5', 'c2c4', 'g8f6', 'c4d5'],
        notes: [
          null,
          null,
          null,
          null,
          'Trade off the flank pawn immediately to gain an undisputed central majority.',
        ],
      },
      {
        moves: ['d2d4', 'g8f6', 'c2c4', 'e7e6', 'b1c3'],
        notes: [
          null,
          null,
          'Claim queenside space early before Black establishes a pawn in the centre.',
          null,
          'Control e4 and stay ready for Queen’s Gambit or Nimzo-Indian setups.',
        ],
      },
      {
        moves: ['d2d4', 'g8f6', 'c2c4', 'g7g6', 'b1c3'],
        notes: [
          null,
          null,
          null,
          null,
          'Contest the e4 square to build a broad central pawn front.',
        ],
      },
      {
        moves: ['d2d4', 'e7e6', 'c2c4'],
        notes: [
          null,
          null,
          'Claim queenside space early and invite transpositions to Queen’s Gambit lines.',
        ],
      },
    ],
  },
  {
    id: 'london',
    label: 'London System',
    side: 'w',
    group: 'White',
    title: '1. d4 and 2. Bf4 — sturdy, universal pawn pyramid setup',
    lines: [
      {
        moves: ['d2d4', 'd7d5', 'c1f4', 'g8f6', 'e2e3', 'e7e6', 'g1f3'],
        notes: [
          'Anchor the centre with d4 to launch a solid, universal London setup.',
          null,
          'Plant your dark-squared bishop outside the pawn chain on its signature diagonal.',
          null,
          'Support d4 solidly and clear the diagonal for your light-squared bishop.',
          null,
          'Control the e5 outpost and prepare smooth kingside castling.',
        ],
      },
      {
        moves: ['d2d4', 'd7d5', 'c1f4', 'g8f6', 'e2e3', 'c7c5', 'c2c3'],
        notes: [
          null,
          null,
          null,
          null,
          null,
          null,
          'Complete the rock-solid London pawn pyramid to absorb queenside pressure.',
        ],
      },
      {
        moves: ['d2d4', 'd7d5', 'c1f4', 'c7c5', 'e2e3'],
        notes: [
          null,
          null,
          null,
          null,
          'Defend d4 securely and open lines for your kingside pieces.',
        ],
      },
      {
        moves: ['d2d4', 'd7d5', 'c1f4', 'e7e6', 'e2e3'],
        notes: [
          null,
          null,
          null,
          null,
          'Reinforce the central d4 anchor before developing your knights and light bishop.',
        ],
      },
      {
        moves: ['d2d4', 'g8f6', 'c1f4', 'g7g6', 'e2e3'],
        notes: [
          null,
          null,
          'Deploy the dark-squared bishop before locking in your e3 pawn chain.',
          null,
          'Build a sturdy central triangle to blunt Black’s fianchettoed bishop.',
        ],
      },
      {
        moves: ['d2d4', 'g8f6', 'c1f4', 'e7e6', 'e2e3'],
        notes: [
          null,
          null,
          null,
          null,
          'Support d4 calmly while keeping control over the key e5 square.',
        ],
      },
      {
        moves: ['d2d4', 'g8f6', 'c1f4', 'c7c5', 'e2e3'],
        notes: [
          null,
          null,
          null,
          null,
          'Hold the d4 anchor steady before supporting it further with c3.',
        ],
      },
      {
        moves: ['d2d4', 'e7e6', 'c1f4'],
        notes: [
          null,
          null,
          'Activate your c1 bishop outside the pawn chain before pushing e3.',
        ],
      },
      {
        moves: ['d2d4', 'c7c6', 'c1f4'],
        notes: [
          null,
          null,
          'Develop the bishop outside the pawn chain against Black’s Slav-style setup.',
        ],
      },
      {
        moves: ['d2d4', 'c7c5', 'c2c3', 'd7d5', 'c1f4'],
        notes: [
          null,
          null,
          'Support d4 with c3 so cxd4 keeps a central pawn and leaves f4 open.',
          null,
          'Plant your dark-squared bishop on f4 outside the pawn chain.',
        ],
      },
      {
        moves: ['d2d4', 'c7c5', 'c2c3', 'g8f6', 'c1f4'],
        notes: [
          null,
          null,
          null,
          null,
          'Develop the bishop actively to f4 toward your standard London structure.',
        ],
      },
      {
        moves: ['d2d4', 'c7c5', 'c2c3', 'e7e6', 'c1f4'],
        notes: [
          null,
          null,
          null,
          null,
          'Plant the dark-squared bishop on f4 before closing the chain with e3.',
        ],
      },
      {
        moves: ['d2d4', 'c7c5', 'c2c3', 'c5d4', 'c3d4'],
        notes: [
          null,
          null,
          null,
          null,
          'Recapture with the c-pawn to preserve your central d4 anchor and open c-file.',
        ],
      },
    ],
  },
  {
    id: 'kings-gambit',
    label: "King's Gambit",
    side: 'w',
    group: 'White',
    title: '1. e4 e5 2. f4 — sacrifice a flank pawn for a fierce kingside attack',
    lines: [
      {
        moves: ['e2e4', 'e7e5', 'f2f4', 'e5f4', 'g1f3', 'g7g5', 'f1c4'],
        notes: [
          'Open central lines immediately to set up the aggressive King’s Gambit.',
          null,
          'Offer the f4 pawn to deflect Black’s centre and pry open the f-file.',
          null,
          'Develop with tempo to stop Qh4+ and target the advanced f4 pawn.',
          null,
          'Aim straight at Black’s vulnerable f7 pawn for a rapid kingside assault.',
        ],
      },
      {
        moves: ['e2e4', 'e7e5', 'f2f4', 'e5f4', 'g1f3', 'd7d5', 'e4d5'],
        notes: [
          null,
          null,
          null,
          null,
          null,
          null,
          'Clear the centre so your pieces can seize active open files.',
        ],
      },
      {
        moves: ['e2e4', 'e7e5', 'f2f4', 'e5f4', 'g1f3', 'g8f6', 'e4e5'],
        notes: [
          null,
          null,
          null,
          null,
          null,
          null,
          'Drive Black’s knight away immediately and grab attacking space.',
        ],
      },
      {
        moves: ['e2e4', 'e7e5', 'f2f4', 'd7d5', 'e4d5'],
        notes: [
          null,
          null,
          null,
          null,
          'Open the e-file immediately against the Falkbeer Countergambit.',
        ],
      },
      {
        moves: ['e2e4', 'e7e5', 'f2f4', 'f8c5', 'g1f3'],
        notes: [
          null,
          null,
          null,
          null,
          'Develop naturally to fight for the centre and cover early queen checks.',
        ],
      },
      {
        moves: ['e2e4', 'e7e5', 'f2f4', 'b8c6', 'g1f3'],
        notes: [
          null,
          null,
          null,
          null,
          'Develop the knight and guard against early queen checks on h4.',
        ],
      },
    ],
  },
  {
    id: 'fried-liver',
    label: 'Fried Liver / Knight Attack',
    side: 'w',
    group: 'White',
    title: '1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6 4. Ng5 — tactical strike on f7',
    lines: [
      {
        moves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'g8f6', 'f3g5', 'd7d5', 'e4d5', 'f6d5', 'g5f7'],
        notes: [
          'Open the e-file and bishop diagonal to hunt Black’s f7 square.',
          null,
          'Attack e5 immediately while steering toward the sharp Knight Attack.',
          null,
          'Target f7 directly to invite Black’s knight to f6.',
          null,
          'Double-attack f7 right away with knight and bishop to spark tactics.',
          null,
          'Break open the centre toward f7 before Black finishes consolidating.',
          null,
          'Sacrifice the knight on f7 to drag Black’s king into the crossfire.',
        ],
      },
      {
        moves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'g8f6', 'f3g5', 'd7d5', 'e4d5', 'c6a5', 'c4b5'],
        notes: [
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          'Deliver check to disrupt Black’s coordination while holding the extra pawn.',
        ],
      },
      {
        moves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'g8f6', 'f3g5', 'f8c5', 'c4f7'],
        notes: [
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          'Capture f7 with check to strip Black’s castling rights cleanly.',
        ],
      },
      // Transposition via 1...Nc6 2. Nf3 e5
      {
        moves: ['e2e4', 'b8c6', 'g1f3', 'e7e5', 'f1c4'],
        notes: [
          null,
          null,
          'Attack the centre with development while keeping Knight Attack lines open.',
          null,
          null,
        ],
      },
    ],
  },
  {
    id: 'ruy-lopez',
    label: 'Ruy Lopez',
    side: 'w',
    group: 'White',
    title: '1. e4 e5 2. Nf3 Nc6 3. Bb5 — pressure the c6 knight and central e5 pawn',
    lines: [
      {
        moves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5', 'a7a6', 'b5a4', 'g8f6', 'e1g1'],
        notes: [
          'Claim central space and open the diagonal for the Spanish bishop.',
          null,
          'Attack Black’s e5 pawn while developing your kingside knight.',
          null,
          'Pressure the c6 defender to challenge Black’s grip on e5.',
          null,
          'Keep your Spanish bishop active along the dangerous a4-e8 diagonal.',
          null,
          'Castle safely and prepare Re1 to fortify the e4 centre.',
        ],
      },
      {
        moves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5', 'g8f6', 'e1g1'],
        notes: [
          null,
          null,
          null,
          null,
          null,
          null,
          'Castle quickly against the Berlin Defense and prepare Re1.',
        ],
      },
      {
        moves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5', 'd7d6', 'd2d4'],
        notes: [
          null,
          null,
          null,
          null,
          null,
          null,
          'Open central lines immediately against Black’s cramped Steinitz setup.',
        ],
      },
      {
        moves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5', 'f8c5', 'c2c3'],
        notes: [
          null,
          null,
          null,
          null,
          null,
          null,
          'Prepare d4 with tempo against Black’s exposed bishop on c5.',
        ],
      },
      {
        moves: ['e2e4', 'b8c6', 'g1f3', 'e7e5', 'f1b5'],
        notes: [
          null,
          null,
          'Develop cleanly toward the centre so Ruy Lopez lines remain ready.',
          null,
          null,
        ],
      },
    ],
  },
  {
    id: 'vienna',
    label: 'Vienna Game',
    side: 'w',
    group: 'White',
    title: '1. e4 e5 2. Nc3 — flexible development keeping a sharp f4 break ready',
    lines: [
      {
        moves: ['e2e4', 'e7e5', 'b1c3', 'g8f6', 'f2f4', 'd7d5', 'f4e5'],
        notes: [
          'Control central squares and keep the f-pawn free for an early Vienna attack.',
          null,
          'Guard e4 flexibly with your knight while preparing a timely f4 break.',
          null,
          'Launch the Vienna Gambit to undermine Black’s central pawn immediately.',
          null,
          'Open the f-file and attack Black’s central knight with tempo.',
        ],
      },
      {
        moves: ['e2e4', 'e7e5', 'b1c3', 'g8f6', 'f2f4', 'e5f4', 'e4e5'],
        notes: [
          null,
          null,
          null,
          null,
          null,
          null,
          'Push e5 to chase Black’s knight backward and seize central space.',
        ],
      },
      {
        moves: ['e2e4', 'e7e5', 'b1c3', 'b8c6', 'f1c4', 'g8f6', 'd2d3'],
        notes: [
          null,
          null,
          null,
          null,
          'Aim the bishop at f7 while saving f4 for a kingside storm.',
          null,
          'Consolidate e4 solidly before launching f4 or developing the dark bishop.',
        ],
      },
      {
        moves: ['e2e4', 'e7e5', 'b1c3', 'f8c5', 'g1f3'],
        notes: [
          null,
          null,
          null,
          null,
          'Develop actively to cover h4 and prepare a strong d4 central strike.',
        ],
      },
    ],
  },
  {
    id: 'english',
    label: 'English Opening',
    side: 'w',
    group: 'White',
    title: '1. c4 — clamp down on d5 from the flank for rich positional play',
    lines: [
      {
        moves: ['c2c4', 'e7e5', 'b1c3', 'g8f6', 'g1f3'],
        notes: [
          'Clamp down on the d5 square from the flank for a flexible English setup.',
          null,
          'Reinforce d5 with your knight and prepare a kingside fianchetto.',
          null,
          'Contest e5 and d4 actively while keeping castling ready.',
        ],
      },
      {
        moves: ['c2c4', 'e7e5', 'b1c3', 'b8c6', 'g2g3'],
        notes: [
          null,
          null,
          null,
          null,
          'Prepare to fianchetto your bishop onto the powerful h1-a8 diagonal.',
        ],
      },
      {
        moves: ['c2c4', 'c7c5', 'b1c3', 'b8c6', 'g2g3'],
        notes: [
          null,
          null,
          'Tighten your grip on d5 in the Symmetrical English.',
          null,
          'Aim your light-squared bishop straight down the long diagonal toward d5.',
        ],
      },
      {
        moves: ['c2c4', 'c7c5', 'b1c3', 'g8f6', 'g1f3'],
        notes: [
          null,
          null,
          null,
          null,
          'Develop cleanly and maintain flexible control over the d4 break.',
        ],
      },
      {
        moves: ['c2c4', 'g8f6', 'b1c3', 'e7e6', 'e2e4'],
        notes: [
          null,
          null,
          'Control d5 and keep options open to expand centrally with e4 or d4.',
          null,
          'Claim a broad central footprint against Black’s restrained setup.',
        ],
      },
      {
        moves: ['c2c4', 'g8f6', 'b1c3', 'g7g6', 'e2e4'],
        notes: [
          null,
          null,
          null,
          null,
          'Seize central space before Black completes the kingside fianchetto.',
        ],
      },
      {
        moves: ['c2c4', 'e7e6', 'b1c3', 'd7d5', 'd2d4'],
        notes: [
          null,
          null,
          'Press d5 early while inviting central transpositions.',
          null,
          'Challenge Black’s central d5 pawn directly with your d-pawn.',
        ],
      },
    ],
  },
  // ---- Black defenses / gambits ----
  {
    id: 'sicilian',
    label: 'Sicilian Defense',
    side: 'b',
    group: 'Black',
    title: '1. e4 c5 — fight for d4 asymmetrically with dynamic queenside counterplay',
    lines: [
      {
        moves: ['e2e4', 'c7c5', 'g1f3', 'd7d6', 'd2d4', 'c5d4', 'f3d4', 'g8f6'],
        notes: [
          null,
          'Fight for d4 asymmetrically to create dynamic counterplay and an open c-file.',
          null,
          'Shield e5 and keep your pawn structure flexible for sharp Sicilian play.',
          null,
          'Trade your wing c-pawn for White’s central d-pawn to open the c-file.',
          null,
          'Develop naturally while attacking White’s central e4 pawn with tempo.',
        ],
      },
      {
        moves: ['e2e4', 'c7c5', 'g1f3', 'd7d6', 'f1b5', 'c8d7'],
        notes: [
          null,
          null,
          null,
          null,
          null,
          'Block the check cleanly and challenge White’s active bishop.',
        ],
      },
      {
        moves: ['e2e4', 'c7c5', 'b1c3', 'b8c6', 'g2g3', 'g7g6'],
        notes: [
          null,
          null,
          null,
          'Control d4 and prepare a dark-square fianchetto against the Closed Sicilian.',
          null,
          'Fianchetto your bishop onto g7 to pressure the long dark-square diagonal.',
        ],
      },
      {
        moves: ['e2e4', 'c7c5', 'c2c3', 'd7d5', 'e4d5', 'd8d5'],
        notes: [
          null,
          null,
          null,
          'Strike the centre immediately against the Alapin since c3 blocks Nc3.',
          null,
          'Recapture centrally with the queen to maintain active piece pressure.',
        ],
      },
      {
        moves: ['e2e4', 'c7c5', 'd2d4', 'c5d4'],
        notes: [
          null,
          null,
          null,
          'Capture on d4 immediately to win a central pawn and open the c-file.',
        ],
      },
      {
        moves: ['e2e4', 'c7c5', 'f1c4', 'e7e6'],
        notes: [
          null,
          null,
          null,
          'Blunt White’s c4 bishop diagonal and prepare an easy d5 push.',
        ],
      },
    ],
  },
  {
    id: 'caro-kann',
    label: 'Caro-Kann Defense',
    side: 'b',
    group: 'Black',
    title: '1. e4 c6 2. d4 d5 — rock-solid centre with a free light-squared bishop',
    lines: [
      {
        moves: ['e2e4', 'c7c6', 'd2d4', 'd7d5', 'b1c3', 'd5e4', 'c3e4', 'c8f5'],
        notes: [
          null,
          'Support a sturdy d5 strike without blocking your light-squared bishop.',
          null,
          'Challenge White’s e4 pawn right away from a rock-solid pawn base.',
          null,
          'Trade central pawns to clear an active diagonal for your c8 bishop.',
          null,
          'Develop your light-squared bishop outside the pawn chain before playing e6.',
        ],
      },
      {
        moves: ['e2e4', 'c7c6', 'd2d4', 'd7d5', 'b1d2', 'd5e4', 'd2e4', 'c8f5'],
        notes: [
          null,
          null,
          null,
          null,
          null,
          'Trade pawns in the centre to clear a diagonal for your c8 bishop.',
          null,
          'Activate your c8 bishop outside the chain before closing with e6.',
        ],
      },
      {
        moves: ['e2e4', 'c7c6', 'd2d4', 'd7d5', 'e4e5', 'c8f5'],
        notes: [
          null,
          null,
          null,
          null,
          null,
          'Plant your bishop actively outside the pawn chain before playing e6 and c5.',
        ],
      },
      {
        moves: ['e2e4', 'c7c6', 'd2d4', 'd7d5', 'e4d5', 'c6d5'],
        notes: [
          null,
          null,
          null,
          null,
          null,
          'Recapture toward the centre to open the c-file for queenside play.',
        ],
      },
      {
        moves: ['e2e4', 'c7c6', 'b1c3', 'd7d5'],
        notes: [
          null,
          null,
          null,
          'Claim central space with d5 immediately as planned.',
        ],
      },
      {
        moves: ['e2e4', 'c7c6', 'g1f3', 'd7d5'],
        notes: [
          null,
          null,
          null,
          'Push d5 into the centre to challenge White’s e4 pawn right away.',
        ],
      },
    ],
  },
  {
    id: 'french',
    label: 'French Defense',
    side: 'b',
    group: 'Black',
    title: '1. e4 e6 2. d4 d5 — counterattack White’s pawn chain with c5',
    lines: [
      {
        moves: ['e2e4', 'e7e6', 'd2d4', 'd7d5', 'e4e5', 'c7c5', 'c2c3', 'b8c6'],
        notes: [
          null,
          'Prepare a sturdy d5 central counterattack while shielding f7.',
          null,
          'Strike White’s e4 pawn immediately to contest the centre.',
          null,
          'Attack the base of White’s d4-e5 pawn chain right away.',
          null,
          'Pile pressure onto White’s d4 anchor with active queenside development.',
        ],
      },
      {
        moves: ['e2e4', 'e7e6', 'd2d4', 'd7d5', 'b1c3', 'g8f6'],
        notes: [
          null,
          null,
          null,
          null,
          null,
          'Attack e4 directly to force White’s centre to declare itself.',
        ],
      },
      {
        moves: ['e2e4', 'e7e6', 'd2d4', 'd7d5', 'b1d2', 'c7c5'],
        notes: [
          null,
          null,
          null,
          null,
          null,
          'Challenge d4 immediately against the Tarrasch to create open counterplay.',
        ],
      },
      {
        moves: ['e2e4', 'e7e6', 'd2d4', 'd7d5', 'e4d5', 'e6d5'],
        notes: [
          null,
          null,
          null,
          null,
          null,
          'Open the e-file cleanly and free your light-squared bishop.',
        ],
      },
      {
        moves: ['e2e4', 'e7e6', 'g1f3', 'd7d5'],
        notes: [
          null,
          null,
          null,
          'Strike e4 immediately with d5 to enter healthy French structures.',
        ],
      },
      {
        moves: ['e2e4', 'e7e6', 'b1c3', 'd7d5'],
        notes: [
          null,
          null,
          null,
          'Push d5 into the centre to challenge White’s e4 pawn.',
        ],
      },
    ],
  },
  {
    id: 'kings-indian',
    label: "King's Indian Defense",
    side: 'b',
    group: 'Black',
    title: "1. d4 Nf6 2. c4 g6 3. Nc3 Bg7 — hypermodern fianchetto and kingside counterattack",
    lines: [
      {
        moves: ['d2d4', 'g8f6', 'c2c4', 'g7g6', 'b1c3', 'f8g7', 'e2e4', 'd7d6'],
        notes: [
          null,
          'Control e4 flexibly without committing your central pawns yet.',
          null,
          'Prepare to fianchetto your dark-squared bishop onto the long diagonal.',
          null,
          'Plant your bishop on g7 to target the central dark squares.',
          null,
          'Prevent e5 while setting up a timely e5 or c5 central break.',
        ],
      },
      {
        moves: ['d2d4', 'g8f6', 'c2c4', 'g7g6', 'b1c3', 'f8g7', 'g1f3', 'e8g8'],
        notes: [
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          'Castle safely behind your fianchetto before striking the centre.',
        ],
      },
      {
        moves: ['d2d4', 'g8f6', 'c2c4', 'g7g6', 'g1f3', 'f8g7'],
        notes: [
          null,
          null,
          null,
          null,
          null,
          'Fianchetto your bishop to g7 and stay ready to castle kingside.',
        ],
      },
      {
        moves: ['d2d4', 'g8f6', 'g1f3', 'g7g6', 'c2c4', 'f8g7'],
        notes: [
          null,
          null,
          null,
          'Fianchetto early against Nf3 setups to eye the central dark squares.',
          null,
          'Anchor your bishop on g7 to target d4 and prepare quick castling.',
        ],
      },
      {
        moves: ['d2d4', 'g8f6', 'c1f4', 'g7g6', 'e2e3', 'f8g7'],
        notes: [
          null,
          null,
          null,
          'Prepare Bg7 to contest White’s London bishop on the dark squares.',
          null,
          'Place the bishop on g7 to target d4 and prepare quick castling.',
        ],
      },
      {
        moves: ['c2c4', 'g8f6', 'b1c3', 'g7g6', 'd2d4', 'f8g7'],
        notes: [
          null,
          'Prevent e4 immediately while keeping King’s Indian setups ready.',
          null,
          'Prepare Bg7 to challenge the long dark-square diagonal.',
          null,
          null,
        ],
      },
      {
        moves: ['g1f3', 'g8f6', 'c2c4', 'g7g6', 'b1c3', 'f8g7'],
        notes: [
          null,
          'Match White’s flexible knight move while keeping King’s Indian plans open.',
          null,
          'Prepare to fianchetto your dark-squared bishop onto g7.',
          null,
          'Plant the bishop on g7 to pressure the centre from the flank.',
        ],
      },
    ],
  },
  {
    id: 'petrov',
    label: 'Petrov / Stafford',
    side: 'b',
    group: 'Black',
    title: '1. e4 e5 2. Nf3 Nf6 — active counterattack (with Stafford Gambit lines)',
    lines: [
      {
        moves: ['e2e4', 'e7e5', 'g1f3', 'g8f6', 'f3e5', 'b8c6', 'e5c6', 'd7c6'],
        notes: [
          null,
          'Claim equal central space symmetrically right from move one.',
          null,
          'Counterattack e4 directly instead of passively defending your e5 pawn.',
          null,
          'Launch the sharp Stafford Gambit to target f2 with rapid piece play.',
          null,
          'Open both bishop diagonals to unleash fast tactical pressure on e4 and f2.',
        ],
      },
      {
        moves: ['e2e4', 'e7e5', 'g1f3', 'g8f6', 'b1c3', 'b8c6'],
        notes: [
          null,
          null,
          null,
          null,
          null,
          'Develop symmetrically into a solid, active Four Knights structure.',
        ],
      },
      {
        moves: ['e2e4', 'e7e5', 'g1f3', 'g8f6', 'f1c4', 'f6e4'],
        notes: [
          null,
          null,
          null,
          null,
          null,
          'Capture the undefended e4 pawn immediately to seize central initiative.',
        ],
      },
      {
        moves: ['e2e4', 'e7e5', 'g1f3', 'g8f6', 'd2d4', 'e5d4'],
        notes: [
          null,
          null,
          null,
          null,
          null,
          'Open the e-file while challenging White’s early d4 advance.',
        ],
      },
      {
        moves: ['e2e4', 'e7e5', 'f1c4', 'g8f6'],
        notes: [
          null,
          null,
          null,
          'Attack White’s e4 pawn with tempo against the Bishop’s Opening.',
        ],
      },
      {
        moves: ['e2e4', 'e7e5', 'b1c3', 'g8f6'],
        notes: [
          null,
          null,
          null,
          'Develop your knight actively toward e4 against the Vienna.',
        ],
      },
    ],
  },
  {
    id: 'scandinavian',
    label: 'Scandinavian Defense',
    side: 'b',
    group: 'Black',
    title: '1. e4 d5 — strike White’s centre immediately on move one',
    lines: [
      {
        moves: ['e2e4', 'd7d5', 'e4d5', 'd8d5', 'b1c3', 'd5a5'],
        notes: [
          null,
          'Challenge White’s e4 pawn on move one to open central lines immediately.',
          null,
          'Recapture centrally right away to open space for smooth development.',
          null,
          'Step the queen to a5 to keep pinning c3 and eyeing the queenside.',
        ],
      },
      {
        moves: ['e2e4', 'd7d5', 'e4d5', 'd8d5', 'g1f3', 'c8g4'],
        notes: [
          null,
          null,
          null,
          null,
          null,
          'Pin the f3 knight actively and speed up queenside development.',
        ],
      },
      {
        moves: ['e2e4', 'd7d5', 'b1c3', 'd5d4'],
        notes: [
          null,
          null,
          null,
          'Advance d4 with tempo to push White’s knight off its active square.',
        ],
      },
      {
        moves: ['e2e4', 'd7d5', 'e4e5', 'c7c5'],
        notes: [
          null,
          null,
          null,
          'Attack the base of White’s extended pawn chain right away.',
        ],
      },
      {
        moves: ['e2e4', 'd7d5', 'g1f3', 'd5e4'],
        notes: [
          null,
          null,
          null,
          'Capture the undefended e4 pawn immediately to gain central space.',
        ],
      },
    ],
  },
];

function compileOpening(raw) {
  const book = new Map();
  for (const line of raw.lines) {
    let fen = START_FEN;
    for (let ply = 0; ply < line.moves.length; ply++) {
      const uci = line.moves[ply];
      const pos = parseFen(fen);
      if (!pos) throw new Error(`Invalid FEN compiling opening ${raw.id} at ply ${ply}`);
      const key = positionKey(fen);
      const san = sanOf(fen, uci);
      const next = applyMove(fen, uci);
      if (!next || !san || !key) {
        throw new Error(`Illegal opening move "${uci}" in ${raw.id} at ply ${ply} (${fen})`);
      }
      if (pos.turn === raw.side && !book.has(key)) {
        const note = line.notes[ply];
        if (!note || typeof note !== 'string') {
          throw new Error(`Missing note for ${raw.id} move ${uci} at ply ${ply}`);
        }
        book.set(key, {
          uci,
          san,
          note,
          openingId: raw.id,
          openingLabel: raw.label,
        });
      }
      fen = next;
    }
  }
  return Object.freeze({
    id: raw.id,
    label: raw.label,
    side: raw.side,
    group: raw.group,
    title: raw.title,
    lines: raw.lines,
    book,
  });
}

export const OPENINGS = Object.freeze(
  Object.fromEntries(RAW_OPENINGS.map((raw) => [raw.id, compileOpening(raw)])),
);

const ALL_BOOK_KEYS = new Set();
for (const def of Object.values(OPENINGS)) {
  for (const key of def.book.keys()) ALL_BOOK_KEYS.add(key);
}

export const normalizeOpening = (id) => (typeof id === 'string' && Object.hasOwn(OPENINGS, id) ? id : DEFAULT_OPENING);

export const openingList = (lang = 'en') => {
  const l = normalizeLang(lang);
  return Object.values(OPENINGS).map(({ id, label, side, group, title }) => ({
    id,
    label: l === 'en' ? label : t(`opening.${id}.label`, {}, l),
    side,
    group: group === 'White'
      ? t('controls.openingGroupWhite', {}, l)
      : (group === 'Black' ? t('controls.openingGroupBlack', {}, l) : group),
    title: l === 'en' ? title : t(`opening.${id}.title`, {}, l),
  }));
};

/**
 * Look up a book move for `openingId` in `fen`.
 *  - Returns `null` for `'any'`, invalid FEN, side-to-move mismatch, out-of-book position, or illegal book move.
 *  - When Stockfish MultiPV `analysisLines` is supplied: if rank-1 is a forced mate (`mate > 0`), or the book move
 *    appears in `analysisLines` with `mate <= 0` or `> 150 cp` below rank-1, or `>= 5` scored lines omit the book
 *    move and the tail line already has `mate <= 0` or drops `> 150 cp` below rank-1, returns `{ outOfBook: true, reason: 'tactical-override' }`.
 *  - Otherwise returns `{ uci, san, note, openingId, openingLabel, side, move: { from, to, promotion }, outOfBook: false }`.
 */
export function lookupOpeningMove(openingId, fen, analysisLines = null, opts = {}) {
  const id = normalizeOpening(openingId);
  if (id === DEFAULT_OPENING) return null;
  const l = normalizeLang(opts?.lang);
  const def = OPENINGS[id];
  const pos = parseFen(fen);
  const key = positionKey(fen);
  if (!pos || !key || pos.turn !== def.side) return null;
  const entry = def.book.get(key);
  if (!entry) return null;
  const legal = legalMoves(fen);
  if (!legal.includes(entry.uci)) return null;

  if (Array.isArray(analysisLines) && analysisLines.length > 0) {
    const raw = analysisLines
      .filter((ln) => ln && ln.best)
      .sort((a, b) => (a.multipv ?? 99) - (b.multipv ?? 99));
    const scored = raw.filter((ln) => Number.isFinite(ln.evalCp) || Number.isFinite(ln.mate));
    const rawTop = raw[0] || null;
    const top = scored[0] || null;
    if (top && Number.isFinite(top.mate) && top.mate > 0) {
      return { outOfBook: true, reason: 'tactical-override' };
    }
    const bookLine = scored.find((ln) => uciOf(ln.best) === entry.uci);
    if (bookLine) {
      if (Number.isFinite(bookLine.mate) && bookLine.mate <= 0) {
        return { outOfBook: true, reason: 'tactical-override' };
      }
      if (rawTop && rawTop === top && Number.isFinite(top.evalCp) && Number.isFinite(bookLine.evalCp)) {
        if (top.evalCp - bookLine.evalCp > 150) {
          return { outOfBook: true, reason: 'tactical-override' };
        }
      }
    } else if (rawTop && rawTop === top && scored.length >= 5) {
      const tail = scored[scored.length - 1];
      if (
        (Number.isFinite(tail.mate) && tail.mate <= 0)
        || (Number.isFinite(top.evalCp) && Number.isFinite(tail.evalCp) && top.evalCp - tail.evalCp > 150)
      ) {
        return { outOfBook: true, reason: 'tactical-override' };
      }
    }
  }

  return {
    ...entry,
    openingLabel: l === 'en' ? entry.openingLabel : t(`opening.${id}.label`, {}, l),
    note: translateOpeningNote(entry.note, l),
    side: def.side,
    move: {
      from: entry.uci.slice(0, 2),
      to: entry.uci.slice(2, 4),
      promotion: entry.uci[4] || null,
    },
    outOfBook: false,
  };
}

/**
 * Whether the Opening selector is still relevant during an active game.
 * Pure and never throws on null/bad FEN:
 *  - Returns `false` on null/invalid FEN or fewer than 24 pieces on the board (endgame / simplified position).
 *  - Returns `true` if ANY opening in `OPENINGS` has a book entry for `fen`'s normalized `positionKey`,
 *    OR if `movesCount` is provided (`< 10`, moves 1–5), OR if `movesCount` is omitted and FEN `fullmove <= 6`.
 *  - Returns `false` once past opening phase (`movesCount >= 10` or `fullmove > 6` with no matching book entry).
 */
export function isOpeningPhase(fen, movesCount) {
  try {
    const pos = parseFen(fen);
    const key = positionKey(fen);
    if (!pos || !key) return false;

    let pieceCount = 0;
    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        if (pos.board[r][f]) pieceCount++;
      }
    }
    if (pieceCount < 24) return false;

    if (ALL_BOOK_KEYS.has(key)) return true;

    if (typeof movesCount === 'number' && Number.isFinite(movesCount) && movesCount >= 0) {
      return movesCount < 10;
    }

    const parts = fen.trim().split(/\s+/);
    const fullmove = parts.length >= 6 && /^[1-9]\d*$/.test(parts[5]) ? Number(parts[5]) : null;
    if (fullmove !== null && fullmove > 6) return false;

    return true;
  } catch {
    return false;
  }
}

// ---- persistence (chrome.storage.local, key chessmate.opening) ----
const defaultStorage = () => globalThis.chrome?.storage?.local;

export async function loadOpening(storage = defaultStorage()) {
  try { return normalizeOpening(storage ? (await storage.get(OPENING_KEY))?.[OPENING_KEY] : null); } catch { return DEFAULT_OPENING; }
}

export async function saveOpening(id, storage = defaultStorage()) {
  const o = normalizeOpening(id);
  if (!storage) return o;
  try { await storage.set({ [OPENING_KEY]: o }); } catch { /* ignore: opening still applies for this session */ }
  return o;
}
