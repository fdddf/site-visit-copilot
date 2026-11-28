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
    func testPairCaptureAndCheck() throws {
        let environment = ProcessInfo.processInfo.environment
        guard let code = environment["PAIRING_CODE"], let customer = environment["VISIT"] else { throw XCTSkip("Needs PAIRING_CODE and VISIT") }
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()

        if app.buttons["Enter the code instead"].waitForExistence(timeout: 5) {
            snapshot("1 Welcome")
            app.buttons["Enter the code instead"].tap()
            let server = app.textFields.element(boundBy: 0)
            XCTAssertTrue(server.waitForExistence(timeout: 5))
            server.tap()
            server.typeText("http://localhost:8787")
            let codeField = app.textFields.element(boundBy: 1)
            codeField.tap()
            codeField.typeText(code)
            snapshot("2 Connect")
            app.buttons["Connect"].tap()
        }

        let visit = app.staticTexts[customer]
        XCTAssertTrue(visit.waitForExistence(timeout: 20))
        snapshot("3 Visits")
        visit.tap()

        let shot = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Roof tile'")).firstMatch
        let finish = app.buttons["Check and finish"]
        XCTAssertTrue(finish.waitForExistence(timeout: 10))
        // A row behind the bottom bar counts as hittable, so compare positions instead.
        for _ in 0..<8 where !shot.exists || shot.frame.maxY > finish.frame.minY - 20 { app.swipeUp(velocity: .slow) }
        snapshot("4 Visit")
        shot.tap()

        let library = app.buttons["Choose from library"]
        let allow = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Allow"].firstMatch
        if allow.waitForExistence(timeout: 4) { allow.tap() }
        XCTAssertTrue(library.waitForExistence(timeout: 10))
        snapshot("5 Camera")
        library.tap()
        let photo = app.images.matching(NSPredicate(format: "label BEGINSWITH 'Photo'")).firstMatch
        XCTAssertTrue(photo.waitForExistence(timeout: 15))
        photo.tap()
        let use = app.buttons.matching(NSPredicate(format: "label IN {'Use photo', 'Use it anyway'}")).firstMatch
        XCTAssertTrue(use.waitForExistence(timeout: 15))
        snapshot("6 Review")
        use.tap()
        XCTAssertTrue(shot.waitForExistence(timeout: 10))
        snapshot("7 Uploading or checking")
        let checked = NSPredicate(format: "label CONTAINS 'Done' OR NOT (label CONTAINS 'Photo needed' OR label CONTAINS 'Checking' OR label CONTAINS 'waiting')")
        expectation(for: checked, evaluatedWith: shot)
        waitForExpectations(timeout: 60)
        snapshot("8 Checked by AI")
        print("SHOT RESULT: \(shot.label)")

        app.buttons["Check and finish"].tap()
        XCTAssertTrue(app.navigationBars["Before you leave"].waitForExistence(timeout: 5))
        snapshot("9 Full check running")
        XCTAssertTrue(app.staticTexts["Take these photos"].waitForExistence(timeout: 150) || app.staticTexts["TAKE THESE PHOTOS"].exists)
        snapshot("10 Before you leave")
    }
}
