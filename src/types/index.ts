import { ChatMessage } from "../types";

export * from "./toolCalls";

export interface ChatState {
  chatId: string;
  chatTitle: string;
  messages?: ChatMessage[];
} 
