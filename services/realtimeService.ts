
import { GameState } from '../types';

/*
 * ======================================================================================
 * IMPORTANT NOTE FOR DEVELOPERS
 * ======================================================================================
 * This file simulates a real-time multiplayer backend service using the browser's
 * `localStorage`. This allows for a functional multiplayer experience between different
 * tabs in the SAME BROWSER.
 *
 * FOR REAL CROSS-DEVICE MULTIPLAYER, this service must be replaced with a proper
 * Backend-as-a-Service (BaaS) like Firebase Realtime Database, Supabase, or Ably.
 *
 * The functions below are designed with an API similar to what you would use with
 * a real BaaS to make replacement easier.
 * ======================================================================================
 */

const getGameKey = (gameId: string) => `battleship_${gameId}`;

export const realtimeService = {
  // Creates a new game state in localStorage.
  createGame: async (initialState: GameState): Promise<void> => {
    localStorage.setItem(getGameKey(initialState.gameId), JSON.stringify(initialState));
  },

  // Fetches the current game state.
  getGame: async (gameId: string): Promise<GameState | null> => {
    const gameData = localStorage.getItem(getGameKey(gameId));
    return gameData ? JSON.parse(gameData) : null;
  },

  // Updates the entire game state.
  updateGame: async (gameId: string, newState: GameState): Promise<void> => {
    localStorage.setItem(getGameKey(gameId), JSON.stringify(newState));
  },

  // Listens for changes to the game state from other browser tabs.
  subscribe: (gameId: string, onUpdate: (newState: GameState) => void): (() => void) => {
    const handleStorageChange = (event: StorageEvent) => {
      if (event.key === getGameKey(gameId) && event.newValue) {
        try {
          const newState = JSON.parse(event.newValue);
          onUpdate(newState);
        } catch (error) {
          console.error("Failed to parse game state from localStorage", error);
        }
      }
    };

    window.addEventListener('storage', handleStorageChange);

    // Return an unsubscribe function.
    return () => {
      window.removeEventListener('storage', handleStorageChange);
    };
  },
};
