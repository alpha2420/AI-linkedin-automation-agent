const logBuffer: { time: string; level: string; message: string }[] = [];

const originalLog = console.log;
const originalError = console.error;
const originalWarn = console.warn;

function addLog(level: string, args: any[]) {
  const message = args.map(arg => {
    if (arg instanceof Error) {
      return arg.stack || arg.message;
    }
    return typeof arg === 'object' ? JSON.stringify(arg) : String(arg);
  }).join(' ');

  logBuffer.push({
    time: new Date().toISOString(),
    level,
    message
  });
  
  if (logBuffer.length > 150) {
    logBuffer.shift();
  }
}

// Intercept console outputs
export function initLogger() {
  console.log = (...args: any[]) => {
    addLog('INFO', args);
    originalLog.apply(console, args);
  };
  console.error = (...args: any[]) => {
    addLog('ERROR', args);
    originalError.apply(console, args);
  };
  console.warn = (...args: any[]) => {
    addLog('WARN', args);
    originalWarn.apply(console, args);
  };
}

export function getCapturedLogs() {
  return logBuffer;
}
