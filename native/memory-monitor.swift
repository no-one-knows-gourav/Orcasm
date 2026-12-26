// Tells Orcasm when macOS runs low on memory. Node.js cannot hear this itself.
// Started by src/system/memory-monitor.ts.
//
// Writes one line of JSON at the start, and again whenever the level changes:
//     {"type":"pressure","level":"normal"}     or "warn" or "critical"
// With --once, it exits after the first line.

import Darwin
import Dispatch

func report(_ level: String) {
    print("{\"type\":\"pressure\",\"level\":\"\(level)\"}")
    fflush(stdout)  // otherwise the line could wait in a buffer
}

/// Asks the kernel for the level right now.
func currentLevel() -> String {
    var level: Int32 = 0
    var size = MemoryLayout<Int32>.size
    sysctlbyname("kern.memorystatus_vm_pressure_level", &level, &size, nil, 0)
    switch level {
    case 4: return "critical"
    case 2: return "warn"
    default: return "normal"
    }
}

report(currentLevel())
if CommandLine.arguments.contains("--once") { exit(0) }

// Ctrl+C reaches every process in the terminal. Orcasm handles it and then
// closes our input, so we ignore the signal itself.
signal(SIGINT, SIG_IGN)

let pressure = DispatchSource.makeMemoryPressureSource(
    eventMask: [.normal, .warning, .critical], queue: .main)
pressure.setEventHandler {
    if pressure.data.contains(.critical) {
        report("critical")
    } else if pressure.data.contains(.warning) {
        report("warn")
    } else {
        report("normal")
    }
}
pressure.activate()

// Our input ends when Orcasm stops, even if it crashed. Then we stop too.
let input = DispatchSource.makeReadSource(fileDescriptor: STDIN_FILENO, queue: .main)
input.setEventHandler {
    var byte: UInt8 = 0
    if read(STDIN_FILENO, &byte, 1) <= 0 { exit(0) }
}
input.activate()

dispatchMain()  // wait for events, using no CPU
