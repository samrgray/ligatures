import XCTest

/// Taps through the app with demo data, to catch gestures that stop working.
final class LigatureUITests: XCTestCase {
    let app = XCUIApplication()
    let shots = URL(fileURLWithPath: ProcessInfo.processInfo.environment["SHOTS_DIR"] ?? "/tmp/ligature-uitests")

    override func setUp() {
        continueAfterFailure = false
        try? FileManager.default.createDirectory(at: shots, withIntermediateDirectories: true)
        app.launchArguments = ["-demo"]
        app.launch()
    }

    /// On screen, not just in the hierarchy (off-screen elements can report odd frames).
    private func onScreen(_ e: XCUIElement) -> Bool {
        guard e.exists else { return false }
        let f = e.frame
        return f.width > 0 && f.height > 0 && app.frame.contains(CGPoint(x: f.midX, y: f.midY))
    }

    /// By identifier, whatever type it reports (toolbar buttons can read as pop-up buttons on newer iOS).
    private func element(_ id: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: id).firstMatch
    }

    /// A menu’s item: a menu item on newer iOS, a button on older.
    private func tapMenuItem(_ label: String) {
        let item = app.menuItems[label].firstMatch
        if !item.exists { sleep(1) }
        let button = app.buttons.matching(NSPredicate(format: "label == %@", label))
        if item.waitForExistence(timeout: 3) { item.tap(); return }
        if button.count > 0 { button.element(boundBy: button.count - 1).tap(); return }
        print("NO MENU ITEM \(label):\n" + app.debugDescription.split(separator: "\n").filter { $0.contains(label) || $0.contains("Menu") || $0.contains("Window") }.joined(separator: "\n"))
        XCTFail("no \(label) in the menu")
    }

    private func shot(_ name: String) {
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: shots.appendingPathComponent("\(name).png"))
    }

    /// Tap a row in the middle of the screen and expect the contact card (it has an Edit button).
    private func tapRowOpensCard(_ name: String) {
        XCTAssertTrue(app.cells.firstMatch.waitForExistence(timeout: 5), "contacts list didn’t appear")
        sleep(1)
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        let opened = app.buttons["Edit"].waitForExistence(timeout: 3)
        shot(name)
        print("SCREEN AFTER TAP (\(name)):\n" + app.debugDescription.split(separator: "\n").prefix(60).joined(separator: "\n"))
        XCTAssertTrue(opened, "tapping a contact didn’t open it (\(name))")
    }

    func testTapOpensContact() {
        tapRowOpensCard("ui-tap-tabs")
    }

    /// In a list, the other top-level lists are out of sight, and a new list goes inside it.
    func testAListIsItsOwnSpace() {
        // The tabs read as buttons.
        let book = app.buttons.matching(NSPredicate(format: "label ENDSWITH %@", "Book Club")).firstMatch
        XCTAssertTrue(book.waitForExistence(timeout: 5), "no Book Club tab")
        XCTAssertTrue(app.buttons["Work"].exists, "no Work tab on All")
        book.tap()
        sleep(1)
        shot("ui-space")
        XCTAssertFalse(app.buttons["Work"].exists, "another top-level list still shows in Book Club")
        app.buttons["New List"].firstMatch.tap()
        let field = app.alerts.textFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 3), "no name box")
        field.typeText("Hosts")
        app.alerts.buttons["Create"].tap()
        XCTAssertTrue(app.buttons["Hosts"].waitForExistence(timeout: 3), "the new list isn’t in the space")
        sleep(1)
        shot("ui-space-sublist")
        XCTAssertTrue(book.exists, "the top-level list went away in its sublist")
        XCTAssertFalse(app.buttons["Work"].exists, "another top-level list shows in the sublist")
        app.buttons["All"].firstMatch.tap()
        XCTAssertTrue(app.buttons["Work"].waitForExistence(timeout: 3), "the lists didn’t come back")
        XCTAssertFalse(app.buttons["Hosts"].exists, "a sublist shows among the top-level tabs")
    }

    /// A list chosen in Contacts also decides what Messages and Reminders show, and can be changed from there.
    func testTheListAppliesEverywhere() {
        let work = app.buttons["Work"].firstMatch
        XCTAssertTrue(work.waitForExistence(timeout: 10), "no Work tab")
        // It starts past the right edge, so scroll the tabs to it.
        let book = app.buttons.matching(NSPredicate(format: "label ENDSWITH %@", "Book Club")).firstMatch
        if work.frame.maxX > app.frame.maxX { book.swipeLeft(); sleep(1) }
        work.tap()
        element("tab-reminders").tap()
        let switcher = element("list-switcher")
        XCTAssertTrue(switcher.waitForExistence(timeout: 5), "no list switcher in Reminders")
        XCTAssertTrue(switcher.label.contains("Work"), "Reminders doesn’t name the list: \(switcher.label)")
        XCTAssertTrue(app.staticTexts["Birthday dinner: book a table"].exists, "a reminder for someone on Work is missing")
        XCTAssertFalse(app.staticTexts["Send the book club pick"].exists, "a reminder for someone else still shows")
        sleep(1)
        shot("ui-list-reminders")

        element("tab-messages").tap()
        let rows = app.descendants(matching: .any).matching(identifier: "inbox-row")
        XCTAssertTrue(rows.firstMatch.waitForExistence(timeout: 5), "no conversations for Work")
        sleep(1)
        shot("ui-list-messages")
        // Groups with someone on Work stay, so look for a one-to-one chat with someone who isn’t.
        let someoneElse = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Yusuf Demir")).firstMatch
        XCTAssertFalse(someoneElse.exists, "a conversation with someone else still shows")

        // Everyone again, from here; the other tabs follow.
        element("list-switcher").firstMatch.tap()
        sleep(1)
        shot("ui-list-switcher")
        tapMenuItem("All Contacts")
        XCTAssertTrue(someoneElse.waitForExistence(timeout: 5), "the other conversations didn’t come back")
        element("tab-reminders").tap()
        XCTAssertTrue(app.staticTexts["Send the book club pick"].waitForExistence(timeout: 3), "the other reminders didn’t come back")
        element("tab-contacts").tap()
        XCTAssertTrue(app.buttons["Work"].firstMatch.waitForExistence(timeout: 3), "Contacts is still in the list")
        XCTAssertTrue(app.buttons["Book Club"].firstMatch.exists || app.buttons["📚 Book Club"].firstMatch.exists, "the other lists didn’t come back")
    }

    /// Two lists side by side: add everyone only on one to the other, undo it, and change one person.
    func testCompareLists() {
        XCTAssertTrue(app.buttons["Lists"].firstMatch.waitForExistence(timeout: 5))
        app.buttons["Lists"].firstMatch.tap()
        tapMenuItem("Compare Lists…")
        XCTAssertTrue(element("compare-pick-Book Club").waitForExistence(timeout: 5), "no lists to choose")
        element("compare-pick-Book Club").tap()
        element("compare-pick-Neighbors").tap()
        shot("ui-compare-choose")
        app.buttons["Compare"].firstMatch.tap()
        XCTAssertTrue(element("compare-show").waitForExistence(timeout: 5), "the comparison didn’t open")
        sleep(1)
        shot("ui-compare")
        element("compare-show").tap()
        tapMenuItem("Only Book Club (3)")
        sleep(1)
        app.buttons["Add to"].firstMatch.tap()
        tapMenuItem("Neighbors (3)")
        XCTAssertTrue(app.staticTexts["Added 3 people to Neighbors."].waitForExistence(timeout: 3), "nobody was added")
        element("compare-show").tap()
        tapMenuItem("On both (3)")
        sleep(1)
        shot("ui-compare-added")
        app.buttons["Undo"].firstMatch.tap()
        element("compare-show").tap()
        tapMenuItem("Everyone (7)")
        let jonah = app.buttons["Jonah Albrecht on Neighbors"].firstMatch
        XCTAssertTrue(jonah.waitForExistence(timeout: 3), "no button for one person")
        XCTAssertEqual(jonah.value as? String, "No", "undo didn’t take them off again")
        jonah.tap()
        XCTAssertTrue(app.staticTexts["Added Jonah Albrecht to Neighbors."].waitForExistence(timeout: 3))
        shot("ui-compare-one")
    }

    /// A list’s syncing can be turned off and on from its tab’s menu.
    func testListStopsSyncing() {
        // The tabs read as buttons.
        let book = app.buttons.matching(NSPredicate(format: "label ENDSWITH %@", "Book Club")).firstMatch
        XCTAssertTrue(book.waitForExistence(timeout: 5), "no Book Club tab")
        book.tap()
        sleep(1)
        book.press(forDuration: 0.8)
        let stop = app.buttons["Stop Syncing to Google…"].firstMatch
        XCTAssertTrue(stop.waitForExistence(timeout: 3), "no way to stop syncing")
        stop.tap()
        let keep = app.buttons["Keep Label in Google"].firstMatch
        XCTAssertTrue(keep.waitForExistence(timeout: 3), "didn’t ask about the label")
        shot("ui-list-sync-off")
        keep.tap()
        sleep(1)
        book.press(forDuration: 0.8)
        let on = app.buttons["Sync to Google…"].firstMatch
        XCTAssertTrue(on.waitForExistence(timeout: 3), "syncing didn’t turn off")
        on.tap()
        let sync = app.buttons["Sync"].firstMatch
        XCTAssertTrue(sync.waitForExistence(timeout: 3), "didn’t ask before syncing again")
        shot("ui-list-sync-on")
        sync.tap()
    }

    func testTapOpensContactWithoutTabs() {
        app.terminate()
        app.launchArguments = ["-demo", "-nopins"]
        app.launch()
        tapRowOpensCard("ui-tap-notabs")
    }

    func testSwipeRightClosesCard() {
        app.terminate()
        app.launchArguments = ["-demo", "-nopins"]
        app.launch()
        XCTAssertTrue(app.cells.firstMatch.waitForExistence(timeout: 5))
        sleep(1)
        app.cells.element(boundBy: 0).tap()
        XCTAssertTrue(app.buttons["Edit"].waitForExistence(timeout: 3))
        sleep(1)
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: 0.5))
        start.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.5)))
        sleep(2)
        shot("ui-swipe-right")
        XCTAssertFalse(app.buttons["Edit"].exists, "swiping the card right didn’t close it")
        XCTAssertTrue(app.cells.firstMatch.exists, "the list didn’t come back")
    }

    func testCloseButtonClosesCard() {
        app.terminate()
        app.launchArguments = ["-demo", "-nopins"]
        app.launch()
        XCTAssertTrue(app.cells.firstMatch.waitForExistence(timeout: 5))
        sleep(1)
        app.cells.element(boundBy: 0).tap()
        XCTAssertTrue(app.buttons["Edit"].waitForExistence(timeout: 3))
        sleep(1)
        app.buttons["Close"].firstMatch.tap()
        sleep(2)
        shot("ui-close-button")
        XCTAssertFalse(app.buttons["Edit"].exists, "the ✕ didn’t close the card")
        XCTAssertTrue(app.cells.firstMatch.exists, "the list didn’t come back")
    }

    func testDraftAddsToGoogle() {
        app.terminate()
        app.launchArguments = ["-demo", "-nopins"]
        app.launch()
        XCTAssertTrue(app.cells.firstMatch.waitForExistence(timeout: 5))
        let draftRow = app.cells.containing(.any, identifier: "draft-tag").firstMatch
        XCTAssertTrue(draftRow.waitForExistence(timeout: 3), "no draft shown in the list")
        draftRow.tap()
        // The card shows a small Draft badge by Edit; tapping it offers Add to Google.
        let badge = app.buttons["Draft, only in Ligatures"]
        XCTAssertTrue(badge.waitForExistence(timeout: 3), "the draft’s card has no Draft badge")
        badge.tap()
        let add = app.buttons["Add to Google"]
        XCTAssertTrue(add.waitForExistence(timeout: 3), "the draft has no Add to Google button")
        shot("ui-draft")
        add.tap()
        XCTAssertFalse(add.waitForExistence(timeout: 2), "Add to Google didn’t make it real")
    }

    func testOnlyDrafts() {
        app.terminate()
        app.launchArguments = ["-demo", "-nopins"]
        app.launch()
        XCTAssertTrue(app.cells.firstMatch.waitForExistence(timeout: 5))
        app.buttons["Lists"].firstMatch.tap()
        let only = app.buttons["Only Drafts"]
        XCTAssertTrue(only.waitForExistence(timeout: 3), "the Lists menu has no Only Drafts")
        only.tap()
        let back = app.buttons["Show Everyone"]
        XCTAssertTrue(back.waitForExistence(timeout: 3), "nothing says only drafts are showing")
        sleep(1)
        shot("ui-only-drafts")
        // The draft, and the line that counts contacts.
        XCTAssertLessThanOrEqual(app.cells.count, 2, "someone who isn’t a draft still shows")
        XCTAssertTrue(app.cells.containing(.any, identifier: "draft-tag").firstMatch.exists, "the draft isn’t shown")
        back.tap()
        sleep(1)
        XCTAssertGreaterThan(app.cells.count, 2, "everyone didn’t come back")
    }

    func testHoldingAPhotoStartsSelecting() {
        let row = app.cells.containing(NSPredicate(format: "label CONTAINS %@", "Albrecht")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        XCTAssertFalse(app.navigationBars.buttons["Select"].exists, "the list still has a Select button")
        // The photo sits at the row’s leading edge.
        row.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0.5)).withOffset(CGVector(dx: 40, dy: 0)).press(forDuration: 0.8)
        sleep(1)
        XCTAssertTrue(app.staticTexts["1 Selected"].waitForExistence(timeout: 3), "holding the photo didn’t start selecting")
        // Only the tick selects; the row itself still opens the card.
        app.buttons["Select Will Ashby"].firstMatch.tap()
        sleep(1)
        shot("ui-select")
        XCTAssertTrue(app.staticTexts["2 Selected"].waitForExistence(timeout: 3), "tapping a tick didn’t tick the row")
        XCTAssertFalse(app.buttons["Edit"].exists, "Select mode opened the contact instead")
    }

    func testHoldingAPhotoInTheTableStartsSelecting() {
        XCTAssertTrue(app.cells.firstMatch.waitForExistence(timeout: 5))
        app.buttons["Layout"].tap()
        app.buttons["Table"].tap()
        let photo = app.buttons["Open Jonah Albrecht"]
        XCTAssertTrue(photo.waitForExistence(timeout: 3), "no table")
        photo.press(forDuration: 0.8)
        sleep(1)
        XCTAssertTrue(app.staticTexts["1 Selected"].waitForExistence(timeout: 3), "holding the photo didn’t start selecting")
        app.buttons["Select Will Ashby"].firstMatch.tap()
        sleep(1)
        shot("ui-table-select")
        XCTAssertTrue(app.staticTexts["2 Selected"].waitForExistence(timeout: 3), "tapping a tick didn’t tick the row")
        XCTAssertFalse(app.buttons["Edit"].exists, "Select mode opened the contact instead")
    }

    func testTappingTheHeaderMapOpensTheFullMap() {
        app.terminate()
        app.launchArguments = ["-demo", "-nopins"]
        app.launch()
        let row = app.cells.containing(NSPredicate(format: "label CONTAINS %@", "Ava Chen")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        row.tap()
        // The cards beside the open one are there too, so take the first photo.
        let photo = app.buttons["Enlarge photo"].firstMatch
        XCTAssertTrue(photo.waitForExistence(timeout: 3), "no contact card")
        sleep(1)
        // The map sits right of the photo.
        app.coordinate(withNormalizedOffset: .zero)
            .withOffset(CGVector(dx: app.frame.width * 0.8, dy: photo.frame.midY)).tap()
        XCTAssertTrue(app.buttons["Close"].waitForExistence(timeout: 3), "tapping the map didn’t open it")
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "Quarry Bend")).firstMatch.exists, "no home address")
        sleep(2)
        shot("ui-place-map")
        // The menu opens from its label, inside the labelled element.
        app.buttons["Address: Home"].coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: 0.5)).press(forDuration: 0.6)
        // The menu’s Work: the newest “Work” on screen (the card behind may have one too).
        tapMenuItem("Work")
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "Morrison")).firstMatch.waitForExistence(timeout: 3),
                      "switching to Work didn’t show the work address")
        app.buttons["Close"].tap()
        XCTAssertTrue(photo.waitForExistence(timeout: 3), "closing the map didn’t go back to the card")
    }

    func testAddAFieldAndAColumn() {
        XCTAssertTrue(app.cells.firstMatch.waitForExistence(timeout: 5))
        app.buttons["Layout"].tap()
        app.buttons["Table"].tap()
        // The “+” after the last column opens Columns, where a new field becomes a column in one go.
        let plus = app.buttons["Add a Column"]
        XCTAssertTrue(plus.waitForExistence(timeout: 5), "no + after the last column")
        for _ in 0..<6 where !onScreen(plus) { app.swipeLeft(); sleep(1) }
        XCTAssertTrue(onScreen(plus), "couldn’t scroll to the + after the last column")
        plus.tap()
        XCTAssertTrue(app.buttons["New Field"].waitForExistence(timeout: 3), "no New Field in Columns")
        app.buttons["New Field"].tap()
        let name = app.textFields["Name"]
        XCTAssertTrue(name.waitForExistence(timeout: 3))
        name.tap()
        name.typeText("Favorite coffee")
        app.buttons["Add"].tap()
        XCTAssertTrue(app.staticTexts["Favorite coffee"].waitForExistence(timeout: 3), "the new field isn’t a shown column")
        shot("ui-columns")
        app.buttons["Done"].tap()
        XCTAssertTrue(app.buttons["Favorite coffee"].waitForExistence(timeout: 3), "the column isn’t in the table")
    }

    func testDragColumnHeading() {
        app.terminate()
        // Straight into the table: the Layout menu reads as a pop-up button, not a button, on newer iOS.
        app.launchArguments = ["-demo", "-nopins", "-screen", "table"]
        app.launch()
        let company = app.buttons["Company"]
        let email = app.buttons["Email"].firstMatch
        XCTAssertTrue(company.waitForExistence(timeout: 8), "the table didn’t show")
        XCTAssertTrue(email.exists, "no Email column")
        XCTAssertLessThan(company.frame.minX, email.frame.minX)
        sleep(1)
        // Hold Company, then drag it past Email.
        let from = company.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        let to = email.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).withOffset(CGVector(dx: email.frame.width * 0.4, dy: 0))
        from.press(forDuration: 0.8, thenDragTo: to, withVelocity: .slow, thenHoldForDuration: 0.4)
        sleep(1)
        shot("ui-column-dragged")
        XCTAssertGreaterThan(app.buttons["Company"].frame.minX, app.buttons["Email"].firstMatch.frame.minX,
                             "dragging the Company heading didn’t move it past Email")
    }

    func testPhotosStayPutWhenTableScrollsSideways() {
        app.terminate()
        app.launchArguments = ["-demo", "-nopins", "-screen", "table"]
        app.launch()
        let photo = app.buttons["Open Jonah Albrecht"]
        let company = app.buttons["Company"]
        XCTAssertTrue(photo.waitForExistence(timeout: 8), "no table")
        sleep(1)
        let photoX = photo.frame.minX, companyX = company.frame.minX
        app.swipeLeft()
        sleep(1)
        shot("ui-table-photos-pinned")
        XCTAssertLessThan(company.frame.minX, companyX - 50, "the table didn’t scroll sideways")
        XCTAssertEqual(photo.frame.minX, photoX, accuracy: 1, "the photos didn’t stay put")
        // The photo takes touches where it’s drawn.
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: photoX + photo.frame.width / 2, dy: photo.frame.midY)).tap()
        XCTAssertTrue(app.buttons["Edit"].waitForExistence(timeout: 5), "tapping the photo after scrolling didn’t open the card")
    }

    func testTogetherRowOpensBoth() {
        app.terminate()
        app.launchArguments = ["-demo", "-nopins"]
        app.launch()
        // Each has their own row, next to each other; Rosa’s opens a card that switches to Zoe.
        let row = app.cells.containing(NSPredicate(format: "label CONTAINS %@", "Rosa Alvarez")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 5), "no row for Rosa")
        row.tap()
        let zoe = app.buttons["Zoe"]
        XCTAssertTrue(zoe.waitForExistence(timeout: 3), "no switcher between the two")
        XCTAssertTrue(app.staticTexts["Rosa Alvarez"].exists, "didn’t open Rosa, who’s named first")
        zoe.tap()
        sleep(1)
        shot("ui-together")
        XCTAssertTrue(app.staticTexts["Zoe Abernathy"].waitForExistence(timeout: 3), "switcher didn’t show Zoe")
    }

    func testEditAddress() {
        tapRowOpensCard("ui-open-for-edit")
        app.buttons["Edit"].tap()
        let city = app.textFields["City"].firstMatch
        for _ in 0..<4 where !city.isHittable { app.swipeUp() }
        XCTAssertTrue(city.waitForExistence(timeout: 3), "no address fields in the editor")
        shot("ui-edit-address")
        city.tap()
        // Return puts the keyboard away: while it’s up, the editor’s toolbar buttons may not show to the test.
        city.typeText(" Hill\n")
        sleep(1)
        let done = element("edit-done")
        if !done.waitForExistence(timeout: 10) {
            print("NO DONE:\n" + app.debugDescription.split(separator: "\n").filter { $0.contains("Done") || $0.contains("NavigationBar") || $0.contains("Button") && $0.contains("{{") && !$0.contains("label: '") }.prefix(40).joined(separator: "\n"))
        }
        XCTAssertTrue(done.waitForExistence(timeout: 10), "no Done in the editor")
        done.tap()
        sleep(1)
        shot("ui-after-address")
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "Hill")).firstMatch.waitForExistence(timeout: 3),
                      "edited address didn’t show on the card")

        // The card’s own ••• menu; the list behind it can have a “More” in its toolbar too.
        app.buttons.matching(NSPredicate(format: "label == 'More' AND identifier != 'TopOverflowBarButtonItem'")).firstMatch.tap()
        XCTAssertTrue(app.buttons["Undo Edit"].firstMatch.waitForExistence(timeout: 5), "no Undo Edit in the card’s menu")
        app.buttons["Undo Edit"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Undo the last edit?"].waitForExistence(timeout: 3), "undo didn’t ask first")
        shot("ui-undo-edit")
        app.buttons["Undo Edit"].firstMatch.tap()
        sleep(1)
        shot("ui-after-undo")
        XCTAssertFalse(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "Hill")).firstMatch.exists, "undo left the edited address")
    }

    func testMapShowsPeople() {
        XCTAssertTrue(app.cells.firstMatch.waitForExistence(timeout: 5))
        app.buttons["Layout"].tap()
        app.buttons["Map"].tap()
        let status = app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "on the map")).firstMatch
        XCTAssertTrue(status.waitForExistence(timeout: 5), "map didn’t show")
        sleep(4)
        shot("ui-map")
        app.buttons["map-type-work"].tap()
        sleep(1)
        shot("ui-map-work")
        app.buttons["Add Pin"].tap()
        let field = app.textFields["Search for an address or place"]
        XCTAssertTrue(field.waitForExistence(timeout: 3), "no pin search")
        field.typeText("Central Library\n")
        let result = app.buttons.containing(NSPredicate(format: "label CONTAINS %@", "Central Library")).firstMatch
        XCTAssertTrue(result.waitForExistence(timeout: 3), "no search results")
        result.tap()
        app.buttons["Add"].tap()
        sleep(2)
        shot("ui-map-pin")
        app.buttons["map-type-work"].tap()
        app.buttons["Layout"].tap()
        app.buttons["List"].tap()
        XCTAssertTrue(app.cells.firstMatch.waitForExistence(timeout: 3), "list didn’t come back")
    }

    func testArchiveAndRestore() {
        app.terminate()
        app.launchArguments = ["-demo", "-nopins"]
        app.launch()
        tapRowOpensCard("ui-before-archive")
        app.buttons["More"].tap()
        app.buttons["Archive"].tap()
        XCTAssertTrue(app.navigationBars.buttons["Lists"].waitForExistence(timeout: 3), "didn’t go back to the list")
        app.navigationBars.buttons["Lists"].tap()
        app.buttons.containing(NSPredicate(format: "label BEGINSWITH %@", "Archived")).firstMatch.tap()
        let row = app.buttons["archived-row"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 3), "archived person not in Archived")
        shot("ui-archived")
        row.tap()
        let restore = app.buttons["Restore"]
        XCTAssertTrue(restore.waitForExistence(timeout: 3), "archived card has no Restore")
        restore.tap()
        XCTAssertTrue(app.buttons["Edit"].waitForExistence(timeout: 3), "restored card isn’t editable")
        let back = app.buttons["BackButton"].exists ? app.buttons["BackButton"].firstMatch : app.navigationBars.buttons["Archived"].firstMatch
        if back.exists, back.isHittable { back.tap() } else {
            print("NO BACK BUTTON:\n" + app.debugDescription.split(separator: "\n").prefix(80).joined(separator: "\n"))
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.5))
                .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)))
        }
        XCTAssertTrue(app.staticTexts["No Archived Contacts"].waitForExistence(timeout: 3), "restore didn’t empty the archive")
    }

    /// The card’s Messages tab opens the conversation, and a message can be sent from it.
    func testChatHistoryAndSend() {
        app.terminate()
        app.launchArguments = ["-demo", "-screen", "detail"]
        app.launch()
        XCTAssertTrue(app.buttons["Edit"].waitForExistence(timeout: 10))
        XCTAssertFalse(element("chat-recent").exists, "messages are still with the details")
        shot("ui-card-details")
        element("card-messages").tap()
        XCTAssertTrue(element("chat-recent").waitForExistence(timeout: 5), "no messages in the Messages tab")
        shot("ui-card-messages")
        let open = element("chat-open")
        for _ in 0..<6 where !onScreen(open) { app.swipeUp(); sleep(1) }
        shot("ui-chat-card")
        XCTAssertTrue(onScreen(open), "no messages on the card")
        open.tap()
        let box = element("chat-text")
        XCTAssertTrue(box.waitForExistence(timeout: 5), "the conversation didn’t open")
        shot("ui-chat")
        box.tap()
        box.typeText("No rush.")
        app.buttons["Send"].firstMatch.tap()
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "You: No rush.")).firstMatch.waitForExistence(timeout: 5), "the sent message didn’t show")
        shot("ui-chat-sent")
        // Not the card’s own Close, which is behind it.
        app.navigationBars.buttons["Close"].firstMatch.tap()
        let group = element("chat-group")
        for _ in 0..<4 where !onScreen(group) { app.swipeUp(); sleep(1) }
        shot("ui-chat-groups")
        group.tap()
        XCTAssertTrue(app.navigationBars["Dinner Crew"].waitForExistence(timeout: 5), "the group didn’t open")
        shot("ui-chat-group")
    }

    /// Holding a message replies to it, reacts, edits and unsends.
    func testChatReplyReactEditUnsend() {
        app.terminate()
        app.launchArguments = ["-demo", "-screen", "messages"]
        app.launch()
        let row = element("inbox-row")
        XCTAssertTrue(row.waitForExistence(timeout: 10), "no conversations in Messages")
        shot("ui-messages")
        row.tap()
        let box = element("chat-text")
        XCTAssertTrue(box.waitForExistence(timeout: 5), "the conversation didn’t open")
        sleep(1)
        shot("ui-messages-chat")
        let theirs = bubble("Running ten minutes late")
        XCTAssertTrue(theirs.waitForExistence(timeout: 3))
        theirs.press(forDuration: 1.2)
        shot("ui-chat-menu")
        tapMenuItem("Reply")
        XCTAssertTrue(box.waitForExistence(timeout: 3))
        box.tap()
        box.typeText("No rush.")
        shot("ui-chat-reply")
        app.buttons["Send"].firstMatch.tap()
        let mine = bubble("You: No rush.")
        XCTAssertTrue(mine.waitForExistence(timeout: 5), "the reply didn’t send")
        sleep(1)
        theirs.press(forDuration: 1.2)
        tapMenuItem("React…")
        let laugh = app.buttons["😂"].firstMatch
        XCTAssertTrue(laugh.waitForExistence(timeout: 4), "no reactions to pick")
        shot("ui-chat-react")
        laugh.tap()
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "😂, 1, including you")).firstMatch.waitForExistence(timeout: 4), "the reaction didn’t show")
        mine.press(forDuration: 1.2)
        tapMenuItem("Edit")
        box.tap()
        box.typeText(" Really.")
        app.buttons["Save"].firstMatch.tap()
        let edited = bubble("Really.")
        XCTAssertTrue(edited.waitForExistence(timeout: 5), "the edit didn’t show")
        sleep(1)
        edited.press(forDuration: 1.2)
        tapMenuItem("Unsend…")
        let sure = app.buttons["Unsend"].firstMatch
        XCTAssertTrue(sure.waitForExistence(timeout: 3), "unsending didn’t ask first")
        sure.tap()
        XCTAssertTrue(edited.waitForNonExistence(timeout: 5), "the message is still there")
        shot("ui-chat-unsent")
    }

    /// Signal and texts with the same person are separate conversations in Messages.
    func testSignalAndTextsApart() {
        app.terminate()
        app.launchArguments = ["-demo", "-screen", "messages"]
        app.launch()
        let rows = app.descendants(matching: .any).matching(identifier: "inbox-row")
        XCTAssertTrue(rows.firstMatch.waitForExistence(timeout: 10), "no conversations in Messages")
        element("inbox-filter-all").tap() // it remembers the last one
        sleep(1)
        let box = element("chat-text")
        rows.firstMatch.tap()
        XCTAssertTrue(box.waitForExistence(timeout: 5), "texts didn’t open")
        XCTAssertTrue(bubble("Running ten minutes late").waitForExistence(timeout: 3))
        XCTAssertFalse(bubble("Sent you the address here").exists, "Signal is mixed in with texts")
        XCTAssertFalse(app.buttons["chat-target"].exists, "still asks how to send")
        shot("ui-apart-texts")
        box.tap()
        box.typeText("Just a text.")
        app.buttons["Send"].firstMatch.tap()
        XCTAssertTrue(bubble("You: Just a text.").waitForExistence(timeout: 5), "the text didn’t show")
        app.navigationBars.buttons.firstMatch.tap()
        element("inbox-filter-signal").tap()
        sleep(1)
        // The latest on Signal is theirs too, and its last message is a file.
        let signal = rows.matching(NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", "Ava Chen", "File")).firstMatch
        XCTAssertTrue(signal.waitForExistence(timeout: 3), "no Signal conversation")
        signal.tap()
        XCTAssertTrue(bubble("Sent you the address here").waitForExistence(timeout: 5), "Signal didn’t open")
        XCTAssertFalse(bubble("Running ten minutes late").exists, "texts are mixed in with Signal")
        XCTAssertFalse(bubble("Just a text.").exists, "the text went to Signal")
        shot("ui-apart-signal")
    }

    /// Messages lists groups and email too, and finds them by name.
    func testMessagesGroupAndSearch() {
        app.terminate()
        app.launchArguments = ["-demo"]
        app.launch()
        let button = app.buttons["Messages"].firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 10), "no Messages button")
        shot("ui-list-toolbar")
        button.tap()
        let rows = app.descendants(matching: .any).matching(identifier: "inbox-row")
        XCTAssertTrue(rows.firstMatch.waitForExistence(timeout: 5))
        element("inbox-filter-all").tap() // it remembers the last one
        // Signal only, texts only, and email in its own tab.
        sleep(1)
        shot("ui-messages-tabs")
        // Only the rows on screen count, so go by what they say: each text here ends the same way.
        let texts = rows.matching(NSPredicate(format: "label CONTAINS %@", "Running ten minutes late"))
        XCTAssertTrue(texts.count > 0 && texts.count < rows.count, "\(texts.count) of \(rows.count) are texts")
        element("inbox-filter-signal").tap()
        sleep(1)
        shot("ui-messages-signal")
        XCTAssertTrue(rows.count > 0, "no Signal conversations")
        XCTAssertEqual(texts.count, 0, "Signal shows texts")
        element("inbox-filter-imessage").tap()
        sleep(1)
        XCTAssertTrue(texts.count > 0, "no texts")
        XCTAssertEqual(rows.count, texts.count, "Texts shows Signal")
        element("inbox-filter-all").tap()
        app.buttons["Emails"].firstMatch.tap()
        sleep(1)
        shot("ui-messages-emails")
        XCTAssertFalse(element("inbox-filter-all").exists, "email has the message filters")
        XCTAssertTrue(rows.firstMatch.exists, "no email")
        app.segmentedControls.buttons["Messages"].firstMatch.tap()
        XCTAssertTrue(element("inbox-filter-all").waitForExistence(timeout: 3))
        let field = app.searchFields.firstMatch
        if !field.exists { app.swipeDown() }
        XCTAssertTrue(field.waitForExistence(timeout: 3), "no search")
        field.tap()
        field.typeText("Dinner Crew")
        sleep(1)
        shot("ui-messages-search")
        rows.firstMatch.tap()
        let box = element("chat-text")
        XCTAssertTrue(box.waitForExistence(timeout: 5), "the group didn’t open")
        box.tap()
        box.typeText("See you all there.")
        app.buttons["Send"].firstMatch.tap()
        XCTAssertTrue(bubble("You: See you all there.").waitForExistence(timeout: 5), "the message to the group didn’t show")
        shot("ui-messages-group")
    }

    /// Voice messages play in place, a search finds words in a conversation, and several people make a group.
    func testVoiceSearchAndNewGroup() {
        app.terminate()
        app.launchArguments = ["-demo", "-screen", "messages"]
        app.launch()
        let row = element("inbox-row")
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        XCTAssertTrue(element("chat-text").waitForExistence(timeout: 5))
        XCTAssertTrue(element("chat-record").exists, "no way to record a voice message")
        let voice = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Voice message")).firstMatch
        XCTAssertTrue(voice.waitForExistence(timeout: 3), "no voice message")
        voice.tap()
        shot("ui-chat-voice")
        app.navigationBars["Ava Chen"].buttons.element(boundBy: 0).tap()
        let field = app.searchFields.firstMatch
        if !field.waitForExistence(timeout: 2) { app.swipeDown() }
        XCTAssertTrue(field.waitForExistence(timeout: 3), "no search")
        field.tap()
        field.typeText("address again")
        let hit = element("inbox-hit")
        XCTAssertTrue(hit.waitForExistence(timeout: 6), "the search didn’t look in the messages")
        shot("ui-messages-hits")
        hit.tap()
        XCTAssertTrue(bubble("What’s the address again?").waitForExistence(timeout: 5), "it didn’t go to the message")
        sleep(1)
        shot("ui-messages-found")

        app.terminate()
        app.launch()
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        element("new-message").tap()
        let to = element("new-message-to")
        XCTAssertTrue(to.waitForExistence(timeout: 5), "New Message didn’t open")
        to.tap()
        for name in ["Zoe", "Jonah"] {
            // Not the Messages one, which is behind.
            sleep(1)
            let search = app.searchFields.element(boundBy: app.searchFields.count - 1)
            XCTAssertTrue(search.waitForExistence(timeout: 5))
            search.tap()
            search.typeText(name)
            sleep(1)
            app.buttons.matching(identifier: "pick-person").matching(NSPredicate(format: "label CONTAINS %@", name)).firstMatch.tap()
            if app.buttons["Clear text"].exists { app.buttons["Clear text"].tap() }
        }
        shot("ui-newgroup-people")
        for label in ["Cancel", "Close", "close"] where app.buttons[label].firstMatch.isHittable { app.buttons[label].firstMatch.tap(); break }
        sleep(1)
        XCTAssertTrue(app.navigationBars["2 Chosen"].exists, "people weren’t picked: \(app.navigationBars.allElementsBoundByIndex.map(\.identifier))")
        app.navigationBars["2 Chosen"].buttons.element(boundBy: 0).tap()
        let text = element("new-message-text")
        XCTAssertTrue(text.waitForExistence(timeout: 5), "no message box for the group")
        text.tap()
        text.typeText("Hello both")
        shot("ui-newgroup")
        app.buttons["Send"].firstMatch.tap()
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Hello both")).firstMatch.waitForExistence(timeout: 6), "the group isn’t in the list")
        shot("ui-newgroup-sent")
    }

    /// Reply All fills in everyone, and the email’s own design opens.
    func testEmailReplyAllAndDesign() {
        app.terminate()
        app.launchArguments = ["-demo", "-screen", "detail"]
        app.launch()
        XCTAssertTrue(app.buttons["Edit"].waitForExistence(timeout: 10))
        element("card-messages").tap()
        app.segmentedControls.buttons["Emails"].firstMatch.tap()
        let row = element("email-row")
        for _ in 0..<6 where !onScreen(row) { app.swipeUp(); sleep(1) }
        row.tap()
        let design = element("email-design")
        XCTAssertTrue(design.waitForExistence(timeout: 5), "no original design")
        XCTAssertTrue(element("email-file").exists, "no attachment")
        shot("ui-email-extras")
        design.tap()
        let drawn = app.webViews.staticTexts.firstMatch.waitForExistence(timeout: 60)
        shot("ui-email-design")
        XCTAssertTrue(drawn, "the design is blank. \(element("email-design-failed").exists ? element("email-design-failed").label : "No error.") \(app.webViews.firstMatch.debugDescription)")
        app.navigationBars["Re: Saturday"].buttons["Close"].tap()
        sleep(1)
        element("email-more").tap()
        tapMenuItem("Reply All")
        let cc = element("mail-cc")
        XCTAssertTrue(cc.waitForExistence(timeout: 5), "Reply All didn’t open")
        XCTAssertTrue((cc.value as? String ?? "").contains("priya@example.com"), "Cc isn’t filled in")
        element("mail-body").tap()
        element("mail-body").typeText("Works for everyone.")
        shot("ui-email-replyall")
        app.buttons["Send"].firstMatch.tap()
        XCTAssertTrue(cc.waitForNonExistence(timeout: 5), "sending didn’t close it")
    }

    private func bubble(_ text: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: "chat-bubble").matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
    }

    /// The card’s Messages tab has email too: it opens a message, and a reply can be sent from it.
    func testEmailHistoryAndReply() {
        app.terminate()
        app.launchArguments = ["-demo", "-screen", "detail"]
        app.launch()
        XCTAssertTrue(app.buttons["Edit"].waitForExistence(timeout: 10))
        element("card-messages").tap()
        app.segmentedControls.buttons["Emails"].firstMatch.tap()
        let row = element("email-row")
        for _ in 0..<6 where !onScreen(row) { app.swipeUp(); sleep(1) }
        shot("ui-email-list")
        XCTAssertTrue(onScreen(row), "no email on the card")
        row.tap()
        let reply = element("email-reply")
        XCTAssertTrue(reply.waitForExistence(timeout: 5), "the email didn’t open")
        shot("ui-email-message")
        reply.tap()
        reply.typeText("Plenty of parking.")
        shot("ui-email-reply")
        app.buttons["Send"].firstMatch.tap()
        XCTAssertTrue(reply.waitForNonExistence(timeout: 5), "sending didn’t close the email")
    }

    /// The bar along the bottom switches tabs, goes away under a conversation or a card, and comes back.
    func testTabBar() {
        let contacts = element("tab-contacts"), messages = element("tab-messages"), reminders = element("tab-reminders"), mic = element("log-updates")
        XCTAssertTrue(contacts.waitForExistence(timeout: 10), "no tab bar")
        sleep(1)
        shot("ui-tabs-contacts")
        XCTAssertTrue(contacts.isSelected)
        XCTAssertGreaterThan(mic.frame.minX, reminders.frame.minX, "the mic isn’t at the end")
        XCTAssertLessThan(app.frame.maxY - contacts.frame.maxY, 60, "the bar isn’t at the bottom")

        // Search puts up the keyboard, and the bar makes way.
        app.buttons["Search"].firstMatch.tap()
        XCTAssertTrue(contacts.waitForNonExistence(timeout: 3), "the bar is over the keyboard")
        app.buttons["Cancel"].firstMatch.tap()
        XCTAssertTrue(contacts.waitForExistence(timeout: 3), "the bar didn’t come back after searching")

        messages.tap()
        let row = element("inbox-row")
        XCTAssertTrue(row.waitForExistence(timeout: 5), "no conversations in Messages")
        XCTAssertTrue(messages.isSelected)
        sleep(1)
        shot("ui-tabs-messages")
        row.tap()
        XCTAssertTrue(element("chat-text").waitForExistence(timeout: 5))
        sleep(1)
        shot("ui-tabs-chat")
        XCTAssertFalse(messages.exists, "the bar is still there in a conversation")
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Open ' AND label ENDSWITH 'card'")).firstMatch.tap()
        XCTAssertTrue(app.buttons["Edit"].waitForExistence(timeout: 5), "the card didn’t open over the conversation")
        sleep(1)
        shot("ui-tabs-chat-card")
        app.buttons["Close"].firstMatch.tap()
        XCTAssertTrue(app.buttons["Edit"].waitForNonExistence(timeout: 3))
        XCTAssertTrue(element("chat-text").exists, "closing the card left the conversation")
        app.navigationBars.firstMatch.buttons.element(boundBy: 0).tap()

        XCTAssertTrue(reminders.waitForExistence(timeout: 3), "the bar didn’t come back after the conversation")
        reminders.tap()
        XCTAssertTrue(app.navigationBars["Reminders"].waitForExistence(timeout: 3))
        sleep(1)
        shot("ui-tabs-reminders")
        app.staticTexts["Send the book club pick"].firstMatch.tap()
        XCTAssertTrue(app.buttons["Edit"].waitForExistence(timeout: 5), "tapping a reminder didn’t open their card")
        XCTAssertFalse(reminders.exists, "the bar is over the card")
        app.buttons["Close"].firstMatch.tap()
        XCTAssertTrue(reminders.waitForExistence(timeout: 3), "the bar didn’t come back after the card")
        XCTAssertTrue(app.navigationBars["Reminders"].exists, "closing the card left Reminders")

        mic.tap()
        XCTAssertTrue(element("log-text").waitForExistence(timeout: 5), "the mic didn’t open Log Updates")
        app.buttons["Cancel"].firstMatch.tap()
        XCTAssertTrue(reminders.waitForExistence(timeout: 3))
        XCTAssertTrue(reminders.isSelected, "the mic changed the tab")
        contacts.tap()
        XCTAssertTrue(app.cells.firstMatch.waitForExistence(timeout: 3), "Contacts didn’t come back")
    }

    func testLogUpdates() {
        let mic = element("log-updates")
        XCTAssertTrue(mic.waitForExistence(timeout: 10))
        sleep(1)
        shot("ui-log-button")
        mic.tap()
        let box = element("log-text")
        XCTAssertTrue(box.waitForExistence(timeout: 5), "Log Updates didn’t open")
        shot("ui-log-say")
        box.tap()
        box.typeText("Saw Ava and Marco at the Meetup. Ava works at Fieldwork. I met Lee Moon")
        app.buttons["Review"].firstMatch.tap()
        XCTAssertTrue(app.navigationBars["Check 3 People"].waitForExistence(timeout: 5), "didn’t find three people")
        shot("ui-log-review")
        // Fixing the event for one fixes it for the others.
        let event = app.descendants(matching: .any).matching(identifier: "log-value-seen")
        event.element(boundBy: 0).tap()
        event.element(boundBy: 0).typeText(" Night")
        shot("ui-log-edited")
        XCTAssertEqual(event.element(boundBy: 1).value as? String, event.element(boundBy: 0).value as? String)
        element("log-apply").tap()
        XCTAssertTrue(element("log-apply").waitForNonExistence(timeout: 5), "updating didn’t close the sheet")
        XCTAssertTrue(mic.waitForExistence(timeout: 3))
        shot("ui-log-done")
    }

    func testTableEditsFieldInline() {
        app.terminate()
        app.launchArguments = ["-demo", "-nopins"]
        app.launch()
        XCTAssertTrue(app.cells.firstMatch.waitForExistence(timeout: 5))
        app.buttons["Layout"].tap()
        app.buttons["Table"].tap()
        let header = app.buttons["Company"]
        XCTAssertTrue(header.waitForExistence(timeout: 3), "the table didn’t show")
        shot("ui-table")
        // A field cell turns into a text box in place.
        let cell = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Follow up:")).firstMatch
        // Scroll sideways to the field’s column; the name column stays put.
        let visible = { cell.exists && self.app.frame.contains(CGPoint(x: cell.frame.midX, y: cell.frame.midY)) }
        for _ in 0..<4 where !visible() { app.swipeLeft(); sleep(1) }
        XCTAssertTrue(app.buttons["Zoe Abernathy"].firstMatch.exists || app.staticTexts["Zoe Abernathy"].exists, "the name column scrolled away")
        shot("ui-table-scrolled")
        XCTAssertTrue(visible(), "couldn’t scroll to the field’s column")
        if visible() {
            cell.tap()
            let done = element("date-done")
            if !done.waitForExistence(timeout: 10) {
                print("NO DONE:\n" + app.debugDescription.split(separator: "\n").filter { $0.contains("Done") || $0.contains("NavigationBar") || $0.contains("Button") && $0.contains("{{") && !$0.contains("label: '") }.prefix(40).joined(separator: "\n"))
            }
            XCTAssertTrue(done.waitForExistence(timeout: 3), "the date cell didn’t open a picker")
            done.tap()
            sleep(1)
            XCTAssertFalse(cell.label.hasSuffix("empty"), "picking a date didn’t fill the cell (\(cell.label))")
        }
    }
}
