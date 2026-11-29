import XCTest

/// Drives the real app against a running server. Needs a fresh pairing code:
/// TEST_RUNNER_PAIRING_CODE=ABCD-EFGH TEST_RUNNER_VISIT=Neumann xcodebuild … test
final class WorkflowTests: XCTestCase {
    @MainActor
    private func snapshot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    @MainActor
    func testGuidedCapture() throws {
        let environment = ProcessInfo.processInfo.environment
        guard let code = environment["PAIRING_CODE"], let customer = environment["VISIT"] else { throw XCTSkip("Needs PAIRING_CODE and VISIT") }
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-spokenInstructions", "NO"] // tests stay quiet
        app.launch()

        if app.buttons["Enter the code instead"].waitForExistence(timeout: 5) {
            snapshot("01 Welcome")
            app.buttons["Enter the code instead"].tap()
            let server = app.textFields.element(boundBy: 0)
            XCTAssertTrue(server.waitForExistence(timeout: 5))
            server.tap()
            server.typeText(environment["SERVER"] ?? "http://localhost:8787")
            app.textFields.element(boundBy: 1).tap()
            app.textFields.element(boundBy: 1).typeText(code)
            snapshot("02 Connect")
            app.buttons["Connect"].tap()
        }

        let visit = app.staticTexts[customer]
        XCTAssertTrue(visit.waitForExistence(timeout: 20))
        snapshot("03 Visits")
        app.buttons["Account"].tap()
        XCTAssertTrue(app.navigationBars["Account"].waitForExistence(timeout: 5))
        snapshot("04 Account")
        app.buttons["Done"].tap()

        visit.tap()
        let next = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Next photo'")).firstMatch
        XCTAssertTrue(next.waitForExistence(timeout: 10))
        snapshot("05 Visit")
        // Recording stays impossible until the worker confirms that everyone agreed. The test never records.
        app.buttons["Record the conversation"].tap()
        let start = app.buttons["Start recording"]
        XCTAssertTrue(start.waitForExistence(timeout: 5))
        XCTAssertFalse(start.isEnabled)
        snapshot("05b Agreement")
        app.switches.firstMatch.switches.firstMatch.tap()
        XCTAssertTrue(start.isEnabled)
        app.buttons["Cancel"].tap()
        app.buttons["Add a note, document or photo"].tap()
        XCTAssertTrue(app.buttons["Document"].waitForExistence(timeout: 5))
        snapshot("05c Add")
        app.buttons["Document"].tap()
        XCTAssertTrue(app.buttons["Done"].waitForExistence(timeout: 10))
        let camera = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Allow"].firstMatch
        if camera.waitForExistence(timeout: 4) { camera.tap() }
        app.buttons["Done"].tap()
        XCTAssertTrue(next.waitForExistence(timeout: 5))
        next.tap()

        let allow = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Allow"].firstMatch
        if allow.waitForExistence(timeout: 4) { allow.tap() }
        let library = app.buttons["Choose from library"]
        XCTAssertTrue(library.waitForExistence(timeout: 10))
        snapshot("06 Camera")
        library.tap()
        let photo = app.images.matching(NSPredicate(format: "label BEGINSWITH 'Photo'")).firstMatch
        XCTAssertTrue(photo.waitForExistence(timeout: 15))
        photo.tap()
        let use = app.buttons.matching(NSPredicate(format: "label IN {'Use photo', 'Use it anyway'}")).firstMatch
        XCTAssertTrue(use.waitForExistence(timeout: 15))
        snapshot("07 Review")
        use.tap()
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Saved'")).firstMatch.waitForExistence(timeout: 5))
        snapshot("08 Next photo")
        app.buttons["Done"].tap()

        let done = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Done' AND NOT label BEGINSWITH 'Next'")).firstMatch
        _ = done.waitForExistence(timeout: 60)
        snapshot("09 Checked")
        if done.exists {
            done.tap()
            _ = app.navigationBars.firstMatch.waitForExistence(timeout: 5)
            snapshot("10 Photo sheet")
            app.buttons["Close"].tap()
        }
        app.buttons["Check and finish"].tap()
        XCTAssertTrue(app.navigationBars["Before you leave"].waitForExistence(timeout: 5))
        _ = app.staticTexts["Take these photos"].waitForExistence(timeout: 150)
        snapshot("11 Before you leave")
    }
}
