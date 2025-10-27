
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { GameState, GamePhase, Player, GameMode, CellState, ShipType, Ship } from './types';
import Lobby from './components/Lobby';
import SetupPhase from './components/SetupPhase';
import GamePhaseComponent from './components/GamePhase';
import GameOver from './components/GameOver';
import { realtimeService } from './services/realtimeService';
import { createInitialPlayer, placeShipsForAI, processShot, createEmptyGrid, placeShipsOnBattlefield, BATTLEFIELD_KEY, canPlaceShip, placeShip, advanceTurn } from './services/gameLogic';
import { getAIMove, getAITacticalMove } from './services/geminiService';
import Spinner from './components/Spinner';
import { getGameConfig } from './constants';
import Toast from './components/Toast';

const App: React.FC = () => {
  const [game, setGame] = useState<GameState | null>(null);
  const [playerId, setPlayerId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [toast, setToast] = useState<{ message: string; type: 'error' | 'info' | 'success' } | null>(null);
  const unsubscribeRef = useRef<(() => void) | null>(null);
  // Fix: Initialize useRef with a value (null) to resolve the "Expected 1 arguments, but got 0" error.
  const gameRef = useRef<GameState | null>(null);
  
  useEffect(() => {
    gameRef.current = game;
  }, [game]);

  const showToast = useCallback((message: string, type: 'error' | 'info' | 'success' = 'info') => {
    setToast({ message, type });
  }, []);

  const updateGameState = useCallback(async (newState: GameState) => {
    setGame(newState);
    if (!newState.isOffline) {
      await realtimeService.updateGame(newState.gameId, newState);
    }
  }, []);

  const handleSetActiveAction = async(action: any) => {
    if (!game) return;
    await updateGameState({ ...game, activeAction: action });
  };
  
  const handleUseSkill = useCallback(async(skillType: ShipType, options: any, isAI: boolean = false) => {
    if (!game) return;
    const currentGameState = isAI ? game : JSON.parse(JSON.stringify(game));
    const attacker = currentGameState.players.find((p: Player) => p.id === currentGameState.currentPlayerId)!;

    const logEntry = { turn: currentGameState.turn, playerId: attacker.id, playerName: attacker.name, result: 'SKILL_USED' as const, message: `${skillType} used`};

    let postSkillAction = async (finalGameState: GameState) => {
        await updateGameState(finalGameState);
    };

    switch(skillType) {
        case 'Radarship': {
            const opponent = currentGameState.players.find((p: Player) => p.id !== attacker.id)!;
            const allScannedCells = [];
            // The clicked coordinate is the top-left of the 2x2 scan
            for (let i = 0; i <= 1; i++) {
                for (let j = 0; j <= 1; j++) {
                    const checkX = options.x + j;
                    const checkY = options.y + i;
                    if (checkX >= 0 && checkX < game.gridDimensions.cols && checkY >= 0 && checkY < game.gridDimensions.rows) {
                        allScannedCells.push({ x: checkX, y: checkY });
                    }
                }
            }
    
            if (!attacker.shots[opponent.id]) {
                attacker.shots[opponent.id] = createEmptyGrid(game.gridDimensions.rows, game.gridDimensions.cols);
            }
    
            allScannedCells.forEach(({x, y}) => {
                const opponentCell = opponent.grid[y][x];
                // Only update if it's unknown. Don't overwrite existing hits/misses from normal shots.
                if (attacker.shots[opponent.id][y][x] === CellState.EMPTY) {
                    if (opponentCell === CellState.SHIP || opponentCell === CellState.DECOY) {
                        attacker.shots[opponent.id][y][x] = CellState.HIT;
                    } else {
                        attacker.shots[opponent.id][y][x] = CellState.MISS;
                    }
                }
            });
            
            const cooldown = 3;
            attacker.skillCooldowns.Radarship = cooldown;
            logEntry.message = `Radar Scan used. Cooldown set to 3 turns.`;

            currentGameState.radarScanResult = { playerId: attacker.id, cells: allScannedCells };
            
            postSkillAction = async (finalGameState: GameState) => {
                await updateGameState(finalGameState);
                setTimeout(async () => {
                    // Ref is needed for offline mode to get the latest state post-update
                    const latestGame = finalGameState.isOffline 
                        ? gameRef.current
                        : await realtimeService.getGame(finalGameState.gameId);
                    
                    if (latestGame && latestGame.radarScanResult) {
                        const gameWithoutHint = { ...latestGame, radarScanResult: null };
                        await updateGameState(gameWithoutHint);
                    }
                }, 3000);
            };
            break;
        }
        case 'Repairship': {
            const repairedShip = attacker.ships.find((s: Ship) => s.positions.some(p => p.x === options.x && p.y === options.y));
            if (repairedShip?.isSunk) {
                if (!isAI) showToast("Cannot repair a ship that is already sunk.", "error");
                return; // Abort
            }

            if (attacker.grid[options.y][options.x] === CellState.HIT) {
                const hitTurn = currentGameState.hitLog?.[attacker.id]?.[`${options.x},${options.y}`];
                if (hitTurn && hitTurn < currentGameState.turn) {
                    attacker.grid[options.y][options.x] = CellState.SHIP;
                    attacker.skillUses.Repairship!--;

                    if (repairedShip) {
                        const isStillDamaged = repairedShip.positions.some((p: { y: number; x: number; }) => attacker.grid[p.y][p.x] === CellState.HIT);
                        if (!isStillDamaged) {
                            repairedShip.isDamaged = false;
                        }
                    }

                } else {
                    if(!isAI) showToast("Cannot repair a ship on the same turn it was damaged.", "error");
                    return; // Abort
                }
            }
            break;
        }
        case 'Decoyship': {
            const { x, y, isHorizontal } = options;
            const decoyShipConfig = { name: 'Decoy', length: 3 };

            if (canPlaceShip(attacker.grid, decoyShipConfig, x, y, isHorizontal, game.gridDimensions)) {
                const decoyToPlace: Ship = { ...decoyShipConfig, type: 'Decoyship', positions: [], isSunk: false, isDamaged: false };
                // Use a temporary grid to place the decoy, then mark cells as DECOY type
                const { newGrid: gridWithShip, newShip } = placeShip(attacker.grid, decoyToPlace, x, y, isHorizontal);
                
                newShip.positions.forEach(pos => {
                    gridWithShip[pos.y][pos.x] = CellState.DECOY;
                });

                attacker.grid = gridWithShip;
                attacker.decoyShip = newShip;
                attacker.skillUses.Decoyship!--;
            } else {
                if (!isAI) showToast("Cannot place decoy there. The area is blocked or out of bounds.", "error");
                return; // Abort skill use
            }
            break;
        }
        case 'Commandship': {
            const { shipToMove, x, y, isHorizontal } = options;
            if (!shipToMove) {
                if(!isAI) showToast("No ship selected to move.", "error");
                return;
            }

            const oldPositions = [...shipToMove.positions];
            const opponent = currentGameState.players.find((p: Player) => p.id !== attacker.id)!;
            const opponentShotsGrid = opponent.shots[attacker.id];

            const gridWithoutShip = attacker.grid.map((row: CellState[]) => [...row]);
            oldPositions.forEach(pos => {
                if (gridWithoutShip[pos.y]?.[pos.x]) {
                    gridWithoutShip[pos.y][pos.x] = CellState.EMPTY;
                }
            });
            
            if (canPlaceShip(gridWithoutShip, shipToMove, x, y, isHorizontal, game.gridDimensions)) {
                // Invalidate opponent's radar data for the moved ship.
                // This must be done BEFORE updating the attacker's grid.
                if (opponentShotsGrid) {
                    let informationInvalidated = false;
                    oldPositions.forEach(pos => {
                        // A cell is a "radar hit" if the opponent sees a HIT, but the attacker's own grid just shows a SHIP (i.e., it wasn't a real shot).
                        if (opponentShotsGrid[pos.y][pos.x] === CellState.HIT && attacker.grid[pos.y][pos.x] === CellState.SHIP) {
                            opponentShotsGrid[pos.y][pos.x] = CellState.EMPTY; // Revert to unknown
                            informationInvalidated = true;
                        }
                    });
                    if (informationInvalidated) {
                        logEntry.message = `${attacker.name} relocates a ship, invalidating enemy radar intel.`
                    }
                }

                // Now, apply the changes to the attacker's state
                const { newGrid, newShip } = placeShip(gridWithoutShip, shipToMove, x, y, isHorizontal);
                attacker.ships = attacker.ships.map((s: Ship) => s.name === newShip.name ? newShip : s);
                attacker.grid = newGrid;
                attacker.skillCooldowns.Commandship = 5;
            } else {
                if(!isAI) showToast("Invalid placement for relocated ship.", "error");
                return; 
            }
            break;
        }
    }

    currentGameState.log.unshift(logEntry);
    const finalGameState = advanceTurn(currentGameState);
    await postSkillAction(finalGameState);
  }, [game, showToast, updateGameState]);

  useEffect(() => {
    // Attempt to rejoin an online game from session storage
    const savedGameId = sessionStorage.getItem('battleshipGameId');
    const savedPlayerId = sessionStorage.getItem('battleshipPlayerId');
    if (savedGameId && savedPlayerId) {
      setIsLoading(true);
      realtimeService.getGame(savedGameId).then(existingGame => {
        if (existingGame) {
          setGame(existingGame);
          setPlayerId(savedPlayerId);
        } else {
          sessionStorage.clear(); // Clear stale data
        }
      }).finally(() => setIsLoading(false));
    }
  }, []);
  
  useEffect(() => {
    if (unsubscribeRef.current) {
        unsubscribeRef.current();
        unsubscribeRef.current = null;
    }
    if (!game?.gameId || game.isOffline) return;

    const unsubscribe = realtimeService.subscribe(game.gameId, (newGameState) => {
      setGame(newGameState);
    });
    unsubscribeRef.current = unsubscribe;

    return () => {
        unsubscribe();
        unsubscribeRef.current = null;
    };
  }, [game?.gameId, game?.isOffline]);
  
  // AI Turn Logic
   useEffect(() => {
    if (game?.phase === GamePhase.PLAYING && game.currentPlayerId) {
        const currentPlayer = game.players.find(p => p.id === game.currentPlayerId);
        if (currentPlayer?.isAI && !currentPlayer.isEliminated) {
            const handleAITurn = async () => {
                await new Promise(resolve => setTimeout(resolve, 1500));
                
                const latestGameState = game.isOffline ? game : (await realtimeService.getGame(game.gameId));
                if (!latestGameState || latestGameState.phase !== GamePhase.PLAYING || latestGameState.currentPlayerId !== currentPlayer.id) return;
                
                if (latestGameState.gameMode === 'TACTICAL') {
                    const opponent = latestGameState.players.find(p => p.id !== currentPlayer.id)!;
                    const move = await getAITacticalMove(currentPlayer, opponent, latestGameState);
                    
                    const fallbackToAttack = async () => {
                        console.error("AI returned invalid move or context changed, falling back to attack:", move);
                        const fallbackMove = await getAIMove(currentPlayer.shots[opponent.id] || createEmptyGrid(game.gridDimensions.rows, game.gridDimensions.cols), opponent.ships, game.gridDimensions);
                        const updatedGame = processShot(latestGameState, opponent.id, fallbackMove.x, fallbackMove.y);
                        await updateGameState(updatedGame);
                    };

                    if (move.action === 'ATTACK') {
                         if (move.coords && typeof move.coords.x === 'number' && typeof move.coords.y === 'number') {
                            const updatedGame = processShot(latestGameState, opponent.id, move.coords.x, move.coords.y);
                            await updateGameState(updatedGame);
                        } else {
                            await fallbackToAttack();
                        }
                    } else if (move.action === 'SKILL') {
                        let skillOptions: any = {};
                        let isValidMove = true;
                        
                        switch (move.shipType) {
                            case 'Decoyship':
                                if(move.coords) {
                                    skillOptions = { x: move.coords.x, y: move.coords.y, isHorizontal: !!move.isHorizontal };
                                } else {
                                    isValidMove = false;
                                }
                                break;
                            case 'Commandship':
                                const shipToMove = currentPlayer.ships.find(s => s.name === move.shipToMove);
                                if (shipToMove && move.newCoords) {
                                    skillOptions = {
                                        shipToMove: shipToMove,
                                        x: move.newCoords.x,
                                        y: move.newCoords.y,
                                        isHorizontal: shipToMove.positions.length > 1 ? shipToMove.positions[0].y === shipToMove.positions[1].y : true
                                    };
                                } else {
                                    isValidMove = false; // AI hallucinated a ship or bad format
                                }
                                break;
                            default: // For Radarship and Repairship
                                if(move.coords) {
                                    skillOptions = move.coords;
                                } else {
                                    isValidMove = false;
                                }
                                break;
                        }

                        if (isValidMove) {
                            await handleUseSkill(move.shipType, skillOptions, true);
                        } else {
                            await fallbackToAttack();
                        }
                    } else {
                        await fallbackToAttack();
                    }
                } else { // Classic and Score Attack AI
                    const { gridDimensions } = game;
                    let targetPlayerId: string | null = null;
                    let shotsGrid: any;
                    let targetShips: any;

                    if (latestGameState.gameMode === 'SCORE_ATTACK') {
                        shotsGrid = currentPlayer.shots[BATTLEFIELD_KEY] || createEmptyGrid(gridDimensions.rows, gridDimensions.cols);
                        targetShips = latestGameState.battlefieldShips;
                    } else {
                        const opponents = latestGameState.players.filter(p => p.id !== currentPlayer.id && !p.isEliminated);
                        if (opponents.length === 0) return; 
                        const targetPlayer = opponents[Math.floor(Math.random() * opponents.length)];
                        targetPlayerId = targetPlayer.id;
                        shotsGrid = currentPlayer.shots[targetPlayer.id] || createEmptyGrid(gridDimensions.rows, gridDimensions.cols);
                        targetShips = targetPlayer.ships;
                    }

                    const { x, y } = await getAIMove(shotsGrid, targetShips, gridDimensions);

                    // Fix: Use game.gameId instead of game.id
                    const latestGameStateAfterMove = game.isOffline ? latestGameState : (await realtimeService.getGame(game.gameId));
                    if (!latestGameStateAfterMove || latestGameStateAfterMove.phase !== GamePhase.PLAYING || latestGameStateAfterMove.currentPlayerId !== currentPlayer.id) return;
                    
                    const updatedGameState = processShot(latestGameStateAfterMove, targetPlayerId, x, y);
                    await updateGameState(updatedGameState);
                }
            };
            handleAITurn();
        }
    }
  }, [game, updateGameState, handleUseSkill]);

  const handleCreateGame = async (playerName: string, fillWithAI: boolean, maxPlayers: number, gameMode: GameMode) => {
    setIsLoading(true);
    const gameId = Math.random().toString(36).substring(2, 8).toUpperCase();
    const newPlayerId = crypto.randomUUID();
    
    const { gridDimensions, shipsConfig } = getGameConfig(maxPlayers, gameMode);
    
    let players: Player[] = [];
    const hostPlayer = createInitialPlayer(newPlayerId, playerName, false, shipsConfig, gridDimensions, gameMode);
    players.push(hostPlayer);
    
    if (fillWithAI) {
      const aiCount = maxPlayers - players.length;
      for (let i = 0; i < aiCount; i++) {
        const aiPlayerId = crypto.randomUUID();
        let aiPlayer = createInitialPlayer(aiPlayerId, `AI Bot ${i + 1}`, true, shipsConfig, gridDimensions, gameMode);
        players.push(aiPlayer);
      }
    }

    const newGameBase = {
        gameId,
        winner: null,
        maxPlayers,
        turn: 1,
        gridDimensions,
        shipsConfig,
        gameMode,
        isOffline: false,
        log: [],
        hitLog: {},
    };

    if (gameMode === 'SCORE_ATTACK') {
        const { battlefieldGrid, battlefieldShips } = placeShipsOnBattlefield(shipsConfig as any, gridDimensions);
        
        const scoreAttackPlayers = players.map(p => ({
            ...p,
            isReady: true,
            ships: [], 
            grid: createEmptyGrid(gridDimensions.rows, gridDimensions.cols),
            shots: { [BATTLEFIELD_KEY]: createEmptyGrid(gridDimensions.rows, gridDimensions.cols) }
        }));

        const newGame: GameState = {
            ...newGameBase,
            phase: GamePhase.PLAYING,
            players: scoreAttackPlayers,
            currentPlayerId: newPlayerId,
            battlefieldGrid,
            battlefieldShips,
        };
        await realtimeService.createGame(newGame);
        setGame(newGame);

    } else { // CLASSIC or TACTICAL MODE
        const classicPlayers = players.map(p => {
          if (p.isAI) {
            return placeShipsForAI(p, shipsConfig as any, gridDimensions);
          }
          return p;
        });

        const newGame: GameState = {
            ...newGameBase,
            phase: GamePhase.SETUP,
            players: classicPlayers,
            currentPlayerId: null,
        };
        await realtimeService.createGame(newGame);
        setGame(newGame);
    }
    
    setPlayerId(newPlayerId);
    sessionStorage.setItem('battleshipGameId', gameId);
    sessionStorage.setItem('battleshipPlayerId', newPlayerId);
    setIsLoading(false);
  };
  
  const handleStartOfflineGame = useCallback((playerName: string, gameMode: GameMode) => {
    setIsLoading(true);
    const newPlayerId = crypto.randomUUID();
    const aiPlayerId = crypto.randomUUID();

    const { gridDimensions, shipsConfig } = getGameConfig(2, gameMode);

    const humanPlayer = createInitialPlayer(newPlayerId, playerName, false, shipsConfig, gridDimensions, gameMode);
    let aiPlayer = createInitialPlayer(aiPlayerId, "Gemini AI", true, shipsConfig, gridDimensions, gameMode);
    aiPlayer = placeShipsForAI(aiPlayer, shipsConfig as any, gridDimensions);

    const offlineGame: GameState = {
      gameId: `offline_${Date.now()}`,
      phase: GamePhase.SETUP,
      players: [humanPlayer, aiPlayer],
      currentPlayerId: null,
      winner: null,
      maxPlayers: 2,
      turn: 1,
      gridDimensions,
      shipsConfig,
      gameMode,
      isOffline: true,
      log: [],
      hitLog: {},
    };

    setGame(offlineGame);
    setPlayerId(newPlayerId);
    sessionStorage.clear();
    setIsLoading(false);
  }, []);

  const handleJoinGame = async (gameId: string, playerName: string) => {
    setIsLoading(true);
    setError(null);
    const existingGame = await realtimeService.getGame(gameId);
    if (!existingGame) {
      setError("Game not found.");
      setIsLoading(false);
      return;
    }
    if (existingGame.players.length >= existingGame.maxPlayers) {
      setError("Game is full.");
      setIsLoading(false);
      return;
    }
    if (existingGame.gameMode === 'SCORE_ATTACK' || existingGame.phase !== GamePhase.SETUP) {
        setError("Cannot join this game; it has already started or is a score-attack game.");
        setIsLoading(false);
        return;
    }
    
    const newPlayerId = crypto.randomUUID();
    const { gridDimensions, shipsConfig, gameMode } = existingGame;
    const newPlayer = createInitialPlayer(newPlayerId, playerName, false, shipsConfig, gridDimensions, gameMode);
    
    const updatedGame = { ...existingGame, players: [...existingGame.players, newPlayer] };
    await updateGameState(updatedGame);
    
    setGame(updatedGame);
    setPlayerId(newPlayerId);
    sessionStorage.setItem('battleshipGameId', gameId);
    sessionStorage.setItem('battleshipPlayerId', newPlayerId);
    setIsLoading(false);
  };
  
  const handleReady = useCallback(async (playerWithShips: Player) => {
    if (!game) return;
    
    let newPlayers = game.players.map(p => p.id === playerWithShips.id ? { ...playerWithShips, isReady: true } : p);
    let newPhase = game.phase;
    let newCurrentPlayerId = game.currentPlayerId;

    const allHumanPlayers = newPlayers.filter(p => !p.isAI);
    const allReady = game.isOffline ? allHumanPlayers.every(p => p.isReady) : allHumanPlayers.every(p => p.isReady) && newPlayers.length === game.maxPlayers;
    
    if (allReady) {
      newPhase = GamePhase.PLAYING;
      newCurrentPlayerId = game.players[0].id;
      
      const { rows, cols } = game.gridDimensions;
      newPlayers = newPlayers.map(player => {
        const opponents = newPlayers.filter(p => p.id !== player.id);
        const newShots = { ...player.shots };
        opponents.forEach(opponent => {
          if (!newShots[opponent.id]) {
            newShots[opponent.id] = createEmptyGrid(rows, cols);
          }
        });
        return { ...player, shots: newShots };
      });
    }
    
    const updatedGame = { ...game, players: newPlayers, phase: newPhase, currentPlayerId: newCurrentPlayerId };
    await updateGameState(updatedGame);
  }, [game, updateGameState]);

  const handleFireShot = async (targetPlayerId: string | null, x: number, y: number) => {
      if (!game || game.currentPlayerId !== playerId) return;
      const updatedGameState = processShot(game, targetPlayerId, x, y);
      await updateGameState(updatedGameState);
  }

  const handleExitGame = async () => {
    const gameToExit = game; 
    const playerToExit = playerId;
    if (unsubscribeRef.current) {
        unsubscribeRef.current();
        unsubscribeRef.current = null;
    }
    sessionStorage.clear();
    setGame(null);
    setPlayerId(null);
    setError(null);

    if (gameToExit?.isOffline || !gameToExit || !playerToExit) {
        return;
    }

    try {
        const latestGame = await realtimeService.getGame(gameToExit.gameId);
        if (!latestGame || !latestGame.players.some(p => p.id === playerToExit)) {
            return; 
        }

        let updatedGame = JSON.parse(JSON.stringify(latestGame));
        const exitingPlayer = updatedGame.players.find((p: Player) => p.id === playerToExit);
        if (exitingPlayer) {
            exitingPlayer.isEliminated = true; // Forfeit by exiting
        }
        
        const activePlayers = updatedGame.players.filter((p: Player) => !p.isEliminated);
        if (activePlayers.length <= 1) {
            updatedGame.phase = GamePhase.GAME_OVER;
            updatedGame.winner = activePlayers.length === 1 ? activePlayers[0].id : null;
        } else if (updatedGame.currentPlayerId === playerToExit) {
             const originalPlayerOrder = latestGame.players;
             const exitingPlayerIndex = originalPlayerOrder.findIndex((p: Player) => p.id === playerToExit);
             let nextPlayerFound = false;
             for (let i = 1; i < originalPlayerOrder.length; i++) {
                 const nextIndex = (exitingPlayerIndex + i) % originalPlayerOrder.length;
                 const potentialNextPlayer = originalPlayerOrder[nextIndex];
                 if (!updatedGame.players.find((p: Player) => p.id === potentialNextPlayer.id)?.isEliminated) {
                     updatedGame.currentPlayerId = potentialNextPlayer.id;
                     nextPlayerFound = true;
                     break;
                 }
             }
             if (!nextPlayerFound) {
                 updatedGame.currentPlayerId = activePlayers[0]?.id || null;
             }
        }
        
        await realtimeService.updateGame(updatedGame.gameId, updatedGame);
    } catch (e) {
        console.error("Error updating game state after player exit:", e);
    }
};

  const currentPlayer = game && playerId ? game.players.find(p => p.id === playerId) : null;
  const isAITurn = game?.phase === GamePhase.PLAYING && !!game.players.find(p => p.id === game.currentPlayerId)?.isAI;
  
  let pageContent;
  if (isLoading) {
    pageContent = <div className="min-h-screen flex flex-col items-center justify-center bg-slate-900"><Spinner /> <p className="mt-4 text-slate-300">Loading Game...</p></div>;
  } else if (!game || !currentPlayer) {
    pageContent = <Lobby onCreateGame={handleCreateGame} onJoinGame={handleJoinGame} onStartOfflineGame={handleStartOfflineGame} />;
  } else if (game.phase === GamePhase.SETUP && (game.gameMode === 'CLASSIC' || game.gameMode === 'TACTICAL')) {
    pageContent = <SetupPhase game={game} currentPlayer={currentPlayer} onReady={handleReady} onExitGame={handleExitGame} showToast={showToast} />;
  } else if (game.phase === GamePhase.PLAYING) {
    pageContent = <GamePhaseComponent game={game} currentPlayer={currentPlayer} onFireShot={handleFireShot} isAITurn={isAITurn} onExitGame={handleExitGame} onSetActiveAction={handleSetActiveAction} onUseSkill={handleUseSkill} />;
  } else if (game.phase === GamePhase.GAME_OVER) {
    pageContent = <GameOver game={game} onExitGame={handleExitGame}/>;
  } else {
    pageContent = <div className="min-h-screen flex items-center justify-center bg-slate-900">Something went wrong.</div>;
  }
  
  return (
    <>
      {pageContent}
      {toast && <Toast message={toast.message} type={toast.type} onClose={() => setToast(null)} />}
    </>
  );
};

export default App;