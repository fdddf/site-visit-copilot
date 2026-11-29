import XCTest

/// Walks through the app for the demo video, while the screen is recorded from outside.
/// Lines starting with "DEMO-MARK" say when each scene begins, so the recording can be cut.
final class DemoRecording: XCTestCase {
    private func mark(_ name: String) { print("DEMO-MARK \(name) \(Date().timeIntervalSince1970)") }
    private func pause(_ seconds: TimeInterval) { Thread.sleep(forTimeInterval: seconds) }

    @MainActor
    func testDemo() throws {
        let environment = ProcessInfo.processInfo.environment
        guard let code = environment["DEMO_CODE"], let server = environment["DEMO_SERVER"], let customer = environment["DEMO_VISIT"] else { throw XCTSkip("Only for recording the demo") }
        continueAfterFailure = false
        let app = XCUIApplication()
        for key in ["DEMO_PHOTOS", "DEMO_SPEECH", "DEMO_RECORDING"] { app.launchEnvironment[key] = environment[key] }
        app.launchArguments = ["-translationLanguage", "en", "-spokenInstructions", "YES"]
        app.launch()
        let allow = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Allow"].firstMatch

        if app.buttons["Enter the code instead"].waitForExistence(timeout: 5) {
            app.buttons["Enter the code instead"].tap()
            let field = app.textFields.element(boundBy: 0)
            XCTAssertTrue(field.waitForExistence(timeout: 5))
            field.tap()
            field.typeText(server)
            app.textFields.element(boundBy: 1).tap()
            app.textFields.element(boundBy: 1).typeText(code)
            app.buttons["Connect"].tap()
        }
        let visit = app.staticTexts[customer]
        XCTAssertTrue(visit.waitForExistence(timeout: 20))
        pause(20) // spoken instructions are saved on the phone
        mark("03_capture")
        pause(1.5)
        visit.tap()
        XCTAssertTrue(app.buttons["Check and finish"].waitForExistence(timeout: 10))
        pause(1.5)
        let cabinet = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Open meter cabinet'")).firstMatch
        for _ in 0..<8 where !cabinet.exists || !cabinet.isHittable { app.swipeUp(velocity: .slow) }
        pause(1)
        cabinet.tap()
        if allow.waitForExistence(timeout: 2) { allow.tap() }
        let shoot = app.buttons["Take photo"]
        XCTAssertTrue(shoot.waitForExistence(timeout: 10))
        mark("03_camera") // the instruction is spoken from here
        pause(7)

        // A photo with glare. Gemini finds the problem while the next photo is already on screen.
        mark("04_check")
        shoot.tap()
        usePhoto(app)
        mark("04_sent")
        let retake = app.buttons["Retake now"]
        XCTAssertTrue(retake.waitForExistence(timeout: 60))
        mark("04_feedback")
        pause(4)
        retake.tap()
        pause(2)
        shoot.tap()
        usePhoto(app)
        pause(1.2)
        mark("04_undo")
        app.buttons["Undo"].tap()
        pause(2)
        shoot.tap()
        usePhoto(app)
        pause(2)
        app.buttons["Done"].tap()
        XCTAssertTrue(app.buttons["Check and finish"].waitForExistence(timeout: 10))
        pause(12)

        mark("05_talk")
        pause(1)
        app.buttons["Record the conversation"].tap()
        let start = app.buttons["Start recording"]
        XCTAssertTrue(start.waitForExistence(timeout: 5))
        mark("15b_consent")
        pause(3)
        app.switches.firstMatch.switches.firstMatch.tap()
        pause(1)
        start.tap()
        XCTAssertTrue(app.buttons["Back to the visit"].waitForExistence(timeout: 10))
        mark("05_live")
        pause(32)
        app.buttons["Back to the visit"].tap()
        pause(1.5)
        let another = app.buttons["Add a note, document or photo"]
        another.tap()
        pause(1)
        app.buttons["Another photo"].tap()
        XCTAssertTrue(shoot.waitForExistence(timeout: 10))
        mark("05_photo")
        pause(5)
        app.buttons["Done"].tap()
        XCTAssertTrue(app.buttons["Check and finish"].waitForExistence(timeout: 10))
        pause(1)
        app.buttons["Stop"].tap()
        pause(25) // the recording is sent and turned into text

        mark("06_leave")
        pause(1)
        app.buttons["Check and finish"].tap()
        XCTAssertTrue(app.staticTexts["Take these photos"].waitForExistence(timeout: 180))
        mark("06_result")
        pause(5)
        app.swipeUp(velocity: .slow)
        pause(4)
        mark("end")
    }

    /// Needs a phone that is already connected. The server is stopped and started from outside.
    @MainActor
    func testOffline() throws {
        let environment = ProcessInfo.processInfo.environment
        guard let customer = environment["DEMO_VISIT"] else { throw XCTSkip("Only for recording the demo") }
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment["DEMO_PHOTOS"] = environment["DEMO_PHOTOS"]
        app.launch()
        let visit = app.staticTexts[customer]
        XCTAssertTrue(visit.waitForExistence(timeout: 20))
        visit.tap()
        let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Roof tile'")).firstMatch
        for _ in 0..<8 where !row.exists || !row.isHittable { app.swipeUp(velocity: .slow) }
        mark("offline_begin")
        pause(7)
        mark("04_offline")
        pause(1)
        row.tap()
        let shoot = app.buttons["Take photo"]
        XCTAssertTrue(shoot.waitForExistence(timeout: 10))
        pause(1.5)
        shoot.tap()
        usePhoto(app)
        pause(0.8)
        app.buttons["Done"].tap()
        pause(1)
        mark("04_waiting")
        pause(5)
        mark("offline_end")
        let sent = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Roof tile' AND NOT label CONTAINS 'waiting'")).firstMatch
        XCTAssertTrue(sent.waitForExistence(timeout: 120))
        mark("04_sending")
        let done = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Roof tile' AND label CONTAINS 'Done'")).firstMatch
        XCTAssertTrue(done.waitForExistence(timeout: 90))
        mark("04_synced")
        pause(4)
        mark("end")
    }

    @MainActor
    private func usePhoto(_ app: XCUIApplication) {
        let use = app.buttons.matching(NSPredicate(format: "label IN {'Use photo', 'Use it anyway'}")).firstMatch
        XCTAssertTrue(use.waitForExistence(timeout: 15))
        pause(1.8)
        use.tap()
    }
}
