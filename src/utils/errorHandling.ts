import { errorLogger } from './errorLogger';

export enum LogLevel {
    ERROR = 0,
    WARNING = 1,
    INFO = 2,
    DEBUG = 3
}

let currentLogLevel: LogLevel = LogLevel.WARNING;

function mapLogLevelToErrorLevel(level: LogLevel): 'error' | 'warn' | 'info' | 'debug' {
    switch (level) {
        case LogLevel.DEBUG:
            return 'debug';
        case LogLevel.INFO:
            return 'info';
        case LogLevel.WARNING:
            return 'warn';
        case LogLevel.ERROR:
        default:
            return 'error';
    }
}

export function setLogLevel(level: LogLevel): void {
    currentLogLevel = level;
    errorLogger.setMinimumLevel(mapLogLevelToErrorLevel(level));
}

export function logError(context: string, message: string, error: unknown): void {
    const text = context ? `${context}: ${message}` : message;
    errorLogger.error(text, error, {
        source: context
    });
}

export function logInfo(context: string, message: string, data?: unknown): void {
    if (currentLogLevel >= LogLevel.INFO) {
        const text = context ? `${context}: ${message}` : message;
        errorLogger.info(text, {
            source: context,
            metadata: typeof data !== 'undefined' ? { data } : undefined
        });
    }
}

export function logDebug(context: string, message: string, data?: unknown): void {
    if (currentLogLevel >= LogLevel.DEBUG) {
        const text = context ? `${context}: ${message}` : message;
        errorLogger.debug(text, {
            source: context,
            metadata: typeof data !== 'undefined' ? { data } : undefined
        });
    }
}
