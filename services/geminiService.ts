
import { GoogleGenAI, Type } from "@google/genai";
import { Grid, CellState, Ship, Player, GameState, ShipType } from '../types';
// Fix: Import createEmptyGrid from gameLogic to resolve reference error.
import { createEmptyGrid } from "./gameLogic";

// This function assumes the API_KEY is set in the environment variables.
// Do not add any UI for managing the API key.
const ai = new GoogleGenAI({ apiKey: process.env.API_KEY! });


// Function to get a move from the Gemini API
export const getAIMove = async (shotsGrid: Grid, targetShips: Ship[], gridDimensions: { rows: number, cols: number }): Promise<{ x: number, y: number }> => {
  try {
    const gridString = shotsGrid.map(row => 
        row.map(cell => {
            if (cell === CellState.HIT) return 'H'; // Active hit
            if (cell === CellState.SUNK) return 'S'; // Sunk ship part
            if (cell === CellState.MISS) return 'M';
            return '.';
        }).join(' ')
    ).join('\n');

    const unsunkShips = targetShips.filter(ship => !ship.isSunk);
    const unsunkShipsString = unsunkShips.length > 0
        ? unsunkShips.map(ship => `- ${ship.name} (length ${ship.length})`).join('\n')
        : 'All target ships are sunk.';

    const prompt = `
You are a world-champion Battleship AI. Your objective is to win by sinking all enemy ships in the fewest moves possible. You MUST use a sophisticated Hunt/Target strategy.

**GRID ANALYSIS**
You are provided with a ${gridDimensions.rows}x${gridDimensions.cols} grid of your previous shots and a list of enemy ships that are still afloat.

- **Grid Legend**:
  - \`.\` : Uncharted waters (valid target).
  - \`M\` : A confirmed miss.
  - \`H\` : A hit on an unsunk ship.
  - \`S\` : Part of a ship that has been sunk.

- **Remaining Enemy Ships**:
${unsunkShipsString}

- **Current Grid State**:
\`\`\`
${gridString}
\`\`\`

**STRATEGIC DIRECTIVES (You MUST follow these rules in order)**

1.  **TARGET MODE (Priority 1)**:
    - **Condition**: If there is at least one 'H' on the grid.
    - **Action**: Your goal is to destroy the ship you've found.
    - **Logic**:
        a. **Identify all 'H' cells.**
        b. **Check for lines**: If two or more 'H's are adjacent (e.g., (3,4) and (4,4)), you have determined the ship's orientation (horizontal in this case). Your **ONLY** valid moves are to fire at the ends of this line (e.g., (2,4) or (5,4)), provided they are valid \`.\` cells.
        c. **Single 'H'**: If you have one or more isolated 'H's (not in a line), pick one and fire at one of its valid, adjacent \`.\` cells (up, down, left, or right).
    - **Your move MUST be adjacent to an 'H'.**

2.  **HUNT MODE (Priority 2)**:
    - **Condition**: If there are NO 'H's on the grid.
    - **Action**: Your goal is to find a new ship.
    - **Logic**:
        a. **Parity Search (Checkerboard)**: You MUST only target cells \`(x, y)\` where \`(x + y)\` is even. This maximizes the efficiency of your search pattern. If all such cells are taken, you may target cells where \`(x + y)\` is odd.
        b. **Ship Probability**: Within the valid search cells, prioritize areas where the largest remaining ships can fit. Avoid firing in areas cluttered with 'M's where no large ships could possibly be.
        c. **Avoid Wasted Shots**: Do NOT fire adjacent to known misses ('M') or sunk ships ('S') unless absolutely necessary.

**OUTPUT INSTRUCTION**
Your response MUST be ONLY the coordinate of your next shot in the format "X,Y".
- X is the column index (0 to ${gridDimensions.cols - 1}).
- Y is the row index (0 to ${gridDimensions.rows - 1}).
- The chosen coordinate MUST be a '.' on the grid.

Example response: \`4,5\`

Analyze the grid and remaining ships, apply the strategy, and provide your single best move.
`;

    const response = await ai.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: prompt,
    });
    
    const text = response.text;
    if (!text) {
        console.error("Gemini response was empty. Falling back to a random move.");
        return getRandomValidMove(shotsGrid, gridDimensions);
    }

    const trimmedText = text.trim();
    const parts = trimmedText.split(',');

    if (parts.length === 2) {
      const x = parseInt(parts[0], 10);
      const y = parseInt(parts[1], 10);
      if (!isNaN(x) && !isNaN(y) && x >= 0 && x < gridDimensions.cols && y >= 0 && y < gridDimensions.rows) {
        // A final check to ensure the AI doesn't pick a spot it already shot at
        if (shotsGrid.length > y && shotsGrid[y].length > x && shotsGrid[y][x] === CellState.EMPTY) {
            return { x, y };
        }
      }
    }
    
    // Fallback to random move if Gemini response is invalid or targets a used cell
    return getRandomValidMove(shotsGrid, gridDimensions);

  } catch (error) {
    console.error("Error fetching AI move from Gemini:", error);
    // Fallback to a random move in case of API error
    return getRandomValidMove(shotsGrid, gridDimensions);
  }
};

const getRandomValidMove = (shotsGrid: Grid, gridDimensions: { rows: number, cols: number }): { x: number, y: number } => {
    const emptyCells: { x: number, y: number }[] = [];
    for (let y = 0; y < gridDimensions.rows; y++) {
        for (let x = 0; x < gridDimensions.cols; x++) {
            if (!shotsGrid[y] || !shotsGrid[y][x] || shotsGrid[y][x] === CellState.EMPTY) {
                emptyCells.push({ x, y });
            }
        }
    }
    if (emptyCells.length === 0) return { x: 0, y: 0 }; // Should not happen in a normal game
    return emptyCells[Math.floor(Math.random() * emptyCells.length)];
};

export const getAITacticalMove = async (aiPlayer: Player, opponent: Player, gameState: GameState): Promise<any> => {
    const { gridDimensions } = gameState;
    const shotsGrid = aiPlayer.shots[opponent.id] || createEmptyGrid(gridDimensions.rows, gridDimensions.cols);

    const gridString = shotsGrid.map(row => 
        row.map(cell => {
            if (cell === CellState.HIT) return 'H';
            if (cell === CellState.SUNK) return 'S';
            if (cell === CellState.MISS) return 'M';
            return '.';
        }).join(' ')
    ).join('\n');

    const ownGridString = aiPlayer.grid.map(row => row.map(cell => {
        if (cell === CellState.HIT) return 'H';
        if (cell === CellState.SUNK) return 'S';
        if (cell === CellState.MISS) return 'M';
        if (cell === CellState.SHIP || cell === CellState.DECOY) return 'O';
        return '.';
    }).join(' ')).join('\n');

    const shipOrder: ShipType[] = ['Mothership', 'Radarship', 'Repairship', 'Commandship', 'Decoyship'];
    const shipStatusStrings: string[] = [];
    shipOrder.forEach(shipType => {
        const ship = aiPlayer.ships.find(s => s.type === shipType);
        if (!ship) return;
        
        const status = ship.isSunk ? 'SUNK' : (ship.isDamaged ? 'DAMAGED' : 'OPERATIONAL');
        let skillInfo = '';
        switch (shipType) {
            case 'Mothership':
                skillInfo = `Primary objective. If this ship is sunk, you lose.`;
                break;
            case 'Radarship':
                skillInfo = `Radar Scan skill. Cooldown: ${aiPlayer.skillCooldowns.Radarship} turns. (Base is 3T).`;
                break;
            case 'Repairship':
                skillInfo = `Repair skill. Uses left: ${aiPlayer.skillUses.Repairship}.`;
                break;
            case 'Commandship':
                skillInfo = `Relocate skill. Cooldown: ${aiPlayer.skillCooldowns.Commandship} turns.`;
                break;
            case 'Decoyship':
                skillInfo = `Place Decoy skill. Uses left: ${aiPlayer.skillUses.Decoyship}.`;
                break;
        }
        shipStatusStrings.push(`- ${ship.name}: ${status}. ${skillInfo}`);
    });
    const fleetStatusString = shipStatusStrings.join('\n');

    const prompt = `
You are a brilliant naval tactician AI. Your mission is to win a game of tactical battleship.
The single, overriding objective is to find and destroy the opponent's 2-square Mothership. All other ships are secondary.

**INTELLIGENCE REPORT (TURN ${gameState.turn})**

**1. Your Fleet Status:**
Your ships' operational status and skill readiness.
${fleetStatusString}

**2. Your Grid (Defensive View):**
This is where you have been hit. 'O' marks your ships. 'H' is a hit on your ship.
\`\`\`
${ownGridString}
\`\`\`

**3. Opponent's Grid (Offensive View):**
These are your shots. 'H' is a confirmed hit. '.' is unknown.
\`\`\`
${gridString}
\`\`\`

**STRATEGIC ANALYSIS & DECISION-MAKING PROCESS**

Follow this thinking process to determine your single best move. Do not use a skill just because it's available; use it because it's the tactically superior choice for this specific turn.

**0. Core Rule: You CANNOT use the skill of a SUNK ship.**

**1. Assess Critical Threats & Opportunities (Highest Priority)**
   - **Is my Mothership damaged?** If YES, and the Repairship is available (not SUNK, uses left > 0), the almost mandatory action is to **REPAIR** it. A damaged Mothership brings you closer to defeat.
   - **Is there a confirmed hit ('H') on the opponent's grid?** If YES, you are in "Target" mode. The mandatory action is to **ATTACK** an adjacent square to sink the discovered ship. This is a critical opportunity to find and destroy the enemy Mothership.

**2. Information Warfare (If no critical threats/opportunities)**
   - **Is my Radarship ready?** If YES (not SUNK, cooldown is 0), a **RADAR SCAN** is a powerful option. The best scan location is a 2x2 area with the most unknown ('.') cells, far from existing misses, to maximize the chance of finding a ship.
   - **Is it better to scan than to attack?** A standard attack might hit a ship by chance, but a radar scan provides guaranteed information over a wider area. If you have large, unexplored sections of the grid, a scan is usually the superior choice.

**3. Standard Operations (If skills are on cooldown or not tactically sound)**
   - If you have no hits and your Radarship is on cooldown or sunk, your action is a standard **ATTACK**.
   - **Where to attack?** Use a checkerboard pattern (target \`(x, y)\` where \`(x + y)\` is even) to efficiently search the grid. Prioritize areas where a 2-square ship (the Mothership) could fit.

**4. Advanced Maneuvers (Consider only if strategically valuable *this turn*)**
   - **Should I use the Commandship?** Look at your own grid. Is the opponent concentrating fire (a cluster of 'M's) near your Mothership? If YES, and your Commandship is ready (not SUNK, cooldown is 0), relocating another valuable ship (like your Radarship) to a different quadrant is a strong defensive move. It forces the opponent to waste time searching a new area. A ship can be relocated to any valid empty squares, including squares where the opponent has previously fired and missed. This makes the Relocate skill a powerful tool for psychological warfare, turning 'safe' missed zones back into dangerous territory for the opponent. Do not use this if the board is still wide open.
   - **Should I use the Decoyship?** Is the opponent getting close to a real ship? If YES, and your Decoyship is ready (not SUNK, uses left > 0), placing a **DECOY** nearby can divert their next shot, buying you valuable time. A good decoy draws fire away from your important assets. Do not use it randomly in an open field early in the game.

**5. Final Review & Action Cancellation**
   - **Review your chosen action.** Is it truly the best option? For example, you might consider using the Commandship, but then realize a standard checkerboard ATTACK has a very high chance of finding the last unknown area where the Mothership could be. In this case, "cancel" your plan to use the skill and choose the ATTACK instead.
   - Your final decision should be the single action that most directly contributes to sinking the enemy Mothership.


**EXECUTION ORDERS (JSON-ONLY OUTPUT)**

Your response MUST be a single, valid JSON object with no other text. Choose ONE action based on your analysis.

- **ATTACK:**
  \`{"action": "ATTACK", "coords": {"x": <col>, "y": <row>}}\`

- **RADAR SCAN:** (coords are the TOP-LEFT of the 2x2 scan)
  \`{"action": "SKILL", "shipType": "Radarship", "coords": {"x": <col>, "y": <row>}}\`

- **REPAIR:** (coords of YOUR OWN damaged ship part.)
  \`{"action": "SKILL", "shipType": "Repairship", "coords": {"x": <col>, "y": <row>}}\`

- **PLACE DECOY:** (coords are the top-left of the 3-square decoy)
  \`{"action": "SKILL", "shipType": "Decoyship", "coords": {"x": <col>, "y": <row>}, "isHorizontal": <true_or_false>}\`

- **RELOCATE SHIP:** (Choose an UNDAMAGED ship that is NOT the Commandship or Mothership. \`shipToMove\` must be the ship's name (e.g. "Radarship"). \`newCoords\` is the new top-left position.)
  \`{"action": "SKILL", "shipType": "Commandship", "shipToMove": "<ship_name>", "newCoords": {"x": <col>, "y": <row>}}\`

**Example Attack:** \`{"action": "ATTACK", "coords": {"x": 4, "y": 5}}\`
**Example Decoy:** \`{"action": "SKILL", "shipType": "Decoyship", "coords": {"x": 1, "y": 1}, "isHorizontal": true}\`
**Example Relocate:** \`{"action": "SKILL", "shipType": "Commandship", "shipToMove": "Radarship", "newCoords": {"x": 8, "y": 1}}\`

Think step-by-step through the priorities. Analyze the grids. Choose the single best action and provide the corresponding JSON.
`;
    try {
        const response = await ai.models.generateContent({
            model: 'gemini-2.5-flash',
            contents: prompt,
            config: {
                responseMimeType: "application/json",
            }
        });
        
        const text = response.text;
        if (!text) throw new Error("Empty response");
        
        // Sanitize the response to remove markdown backticks
        const sanitizedText = text.replace(/```json/g, '').replace(/```/g, '');
        const move = JSON.parse(sanitizedText.trim());

        // Basic validation
        if (move.action && (move.action === "ATTACK" || move.action === "SKILL")) {
            return move;
        }
        throw new Error("Invalid move format");
    } catch(e) {
        console.error("Error getting AI Tactical move, falling back to random attack", e);
        return {
            action: "ATTACK",
            coords: getRandomValidMove(shotsGrid, gridDimensions)
        };
    }
};