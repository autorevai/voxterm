// AutoRev Voice-to-Text — native macOS menu-bar dictation app.
// Owns the global hotkey itself (via CGEventTap) so macOS shows THIS app's
// name in Privacy > Accessibility, and records the mic itself so it shows in
// Privacy > Microphone. Pipeline: hotkey -> ffmpeg record -> Groq Whisper -> paste.
//
// Built by AutoRev (https://autorev.ai). Bring your own free Groq key.
#import <Cocoa/Cocoa.h>
#import <Carbon/Carbon.h>
#import <AVFoundation/AVFoundation.h>

static NSString *kGroqModel = @"whisper-large-v3-turbo";
static NSString *kAutoRevURL = @"https://autorev.ai";
static NSString *kGroqKeysURL = @"https://console.groq.com/keys";

@interface AppDelegate : NSObject <NSApplicationDelegate>
@property (strong) NSStatusItem *statusItem;
@property (assign) CFMachPortRef tap;
@property (strong) AVAudioRecorder *recorder;
@property (strong) NSString *wavPath;
@property (assign) BOOL listening;
@property (strong) NSString *groqKey;
@end

static CGEventRef tapCallback(CGEventTapProxy proxy, CGEventType type, CGEventRef event, void *refcon);

@implementation AppDelegate

// Where we store the user's Groq key. New clean location, with a fallback to
// the legacy path so existing installs keep working.
- (NSString *)configPath {
    NSString *dir = [NSHomeDirectory() stringByAppendingPathComponent:@"Library/Application Support/AutoRev Voice-to-Text"];
    [[NSFileManager defaultManager] createDirectoryAtPath:dir withIntermediateDirectories:YES attributes:nil error:nil];
    return [dir stringByAppendingPathComponent:@"config.json"];
}

- (NSString *)keyFromFile:(NSString *)path {
    NSData *d = [NSData dataWithContentsOfFile:path];
    if (!d) return nil;
    NSDictionary *j = [NSJSONSerialization JSONObjectWithData:d options:0 error:nil];
    NSString *k = j[@"groqApiKey"];
    return k.length ? k : nil;
}

- (NSString *)loadGroqKey {
    NSString *k = [self keyFromFile:[self configPath]];
    if (k) return k;
    // Legacy fallback (older installs saved here).
    k = [self keyFromFile:[NSHomeDirectory() stringByAppendingPathComponent:@".voxterm/config.json"]];
    if (k) return k;
    char *env = getenv("GROQ_API_KEY");
    if (env) return [NSString stringWithUTF8String:env];
    return nil;
}

- (void)saveGroqKey:(NSString *)key {
    NSDictionary *j = @{ @"groqApiKey": key ?: @"", @"groqModel": kGroqModel };
    NSData *d = [NSJSONSerialization dataWithJSONObject:j options:NSJSONWritingPrettyPrinted error:nil];
    [d writeToFile:[self configPath] atomically:YES];
    self.groqKey = key;
}

- (void)setTitleIcon:(BOOL)active {
    dispatch_async(dispatch_get_main_queue(), ^{
        self.statusItem.button.title = active ? @"🔴" : @"🎙️";
    });
}

- (void)applicationDidFinishLaunching:(NSNotification *)note {
    self.groqKey = [self loadGroqKey];

    self.statusItem = [[NSStatusBar systemStatusBar] statusItemWithLength:NSVariableStatusItemLength];
    self.statusItem.button.title = @"🎙️";
    NSMenu *menu = [[NSMenu alloc] init];
    [menu addItemWithTitle:@"AutoRev Voice-to-Text" action:nil keyEquivalent:@""];
    [menu addItem:[NSMenuItem separatorItem]];
    [menu addItemWithTitle:@"Press ⌥Space anywhere to dictate" action:nil keyEquivalent:@""];
    [menu addItem:[NSMenuItem separatorItem]];
    [menu addItemWithTitle:@"About AutoRev Voice-to-Text" action:@selector(showWelcome) keyEquivalent:@""];
    [menu addItemWithTitle:@"Set Groq API Key…" action:@selector(promptForKey) keyEquivalent:@""];
    [menu addItemWithTitle:@"Get a Free Groq Key ↗" action:@selector(openGroqKeys) keyEquivalent:@""];
    [menu addItem:[NSMenuItem separatorItem]];
    [menu addItemWithTitle:@"Built by AutoRev.ai ↗" action:@selector(openAutoRev) keyEquivalent:@""];
    [menu addItem:[NSMenuItem separatorItem]];
    [menu addItemWithTitle:@"Quit" action:@selector(quit) keyEquivalent:@"q"];
    self.statusItem.menu = menu;

    // Accessibility (for the global hotkey). Prompt + retry until granted.
    if (!AXIsProcessTrusted()) {
        NSDictionary *opts = @{ (__bridge NSString *)kAXTrustedCheckOptionPrompt: @YES };
        AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)opts);
    }
    [self installTap];

    // Ask for microphone access up front (native recording needs it).
    [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio completionHandler:^(BOOL granted){ (void)granted; }];

    // First-run onboarding: branded welcome once, then key prompt if needed.
    NSUserDefaults *ud = [NSUserDefaults standardUserDefaults];
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 0.6 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
        if (![ud boolForKey:@"welcomed"]) {
            [self showWelcome];
            [ud setBool:YES forKey:@"welcomed"];
        }
        if (!self.groqKey.length) { [self promptForKey]; }
    });
}

- (void)showWelcome {
    NSAlert *a = [[NSAlert alloc] init];
    a.messageText = @"AutoRev Voice-to-Text";
    a.informativeText =
        @"Free, from the team at AutoRev.ai.\n\n"
        @"AutoRev is the AI studio behind one of the leading AI platforms for home "
        @"and trade service businesses. Our AI answers every call, texts leads "
        @"back, books jobs, and even builds estimates and invoices, so businesses "
        @"close more deals faster, day and night.\n\n"
        @"We also believe in open tools that make everyone more efficient, so this "
        @"one is free. Press Option-Space (⌥Space) anywhere, talk, and your words "
        @"appear right where you are typing.\n\nEnjoy.";
    [a addButtonWithTitle:@"Get Started"];
    [a addButtonWithTitle:@"Learn about AutoRev ↗"];
    NSModalResponse r = [a runModal];
    if (r == NSAlertSecondButtonReturn) { [self openAutoRev]; }
}

- (void)installTap {
    CGEventMask mask = CGEventMaskBit(kCGEventKeyDown);
    CFMachPortRef t = CGEventTapCreate(kCGSessionEventTap, kCGHeadInsertEventTap,
                                       kCGEventTapOptionDefault, mask, tapCallback,
                                       (__bridge void *)self);
    if (!t) {
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC),
                       dispatch_get_main_queue(), ^{ [self installTap]; });
        return;
    }
    self.tap = t;
    CFRunLoopSourceRef src = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, t, 0);
    CFRunLoopAddSource(CFRunLoopGetCurrent(), src, kCFRunLoopCommonModes);
    CGEventTapEnable(t, true);
}

- (void)quit { [NSApp terminate:nil]; }
- (void)openAutoRev { [[NSWorkspace sharedWorkspace] openURL:[NSURL URLWithString:kAutoRevURL]]; }
- (void)openGroqKeys { [[NSWorkspace sharedWorkspace] openURL:[NSURL URLWithString:kGroqKeysURL]]; }

- (void)promptForKey {
    NSAlert *a = [[NSAlert alloc] init];
    a.messageText = @"One quick setup step";
    a.informativeText =
        @"To turn your voice into text, AutoRev Voice-to-Text uses Groq's free Whisper AI. You just need a free key (takes about a minute):\n\n"
        @"1. Click “Get a Free Key” below → sign in with Google\n"
        @"2. Click “Create API Key,” copy the key it gives you\n"
        @"3. Come back here, paste it, and click Save\n\n"
        @"The free tier is plenty for everyday dictation.";
    [a addButtonWithTitle:@"Save"];
    [a addButtonWithTitle:@"Get a Free Key ↗"];
    [a addButtonWithTitle:@"Later"];
    NSTextField *field = [[NSTextField alloc] initWithFrame:NSMakeRect(0, 0, 320, 24)];
    field.placeholderString = @"paste your key here (starts with gsk_…)";
    field.stringValue = self.groqKey ?: @"";
    a.accessoryView = field;
    [[a window] setInitialFirstResponder:field];
    NSModalResponse r = [a runModal];
    if (r == NSAlertFirstButtonReturn) {
        NSString *k = [field.stringValue stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
        if (k.length) [self saveGroqKey:k];
        else { [self openGroqKeys]; dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 1.5 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{ [self promptForKey]; }); }
    } else if (r == NSAlertSecondButtonReturn) {
        // Open the Groq keys page, then reopen this dialog so they can paste when back.
        [self openGroqKeys];
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 1.5 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{ [self promptForKey]; });
    }
}

- (void)toggle {
    if (!self.groqKey.length) { [self promptForKey]; return; }
    if (!self.listening) { [self startRecording]; }
    else { [self stopAndTranscribe]; }
}

- (void)startRecording {
    self.wavPath = [NSTemporaryDirectory() stringByAppendingPathComponent:
                    [NSString stringWithFormat:@"autorev-%.0f.wav", [[NSDate date] timeIntervalSince1970]*1000]];
    // Native macOS recording (AVFoundation) — no ffmpeg dependency. 16kHz mono
    // 16-bit PCM WAV, exactly what Groq Whisper wants.
    NSDictionary *settings = @{
        AVFormatIDKey:            @(kAudioFormatLinearPCM),
        AVSampleRateKey:          @16000.0,
        AVNumberOfChannelsKey:    @1,
        AVLinearPCMBitDepthKey:   @16,
        AVLinearPCMIsFloatKey:    @NO,
        AVLinearPCMIsBigEndianKey:@NO,
    };
    NSError *err = nil;
    self.recorder = [[AVAudioRecorder alloc] initWithURL:[NSURL fileURLWithPath:self.wavPath] settings:settings error:&err];
    if (!self.recorder || ![self.recorder record]) {
        NSLog(@"recorder failed to start: %@", err);
        self.recorder = nil;
        return;
    }
    self.listening = YES;
    [self setTitleIcon:YES];
    [[NSSound soundNamed:@"Pop"] play];
}

- (void)stopAndTranscribe {
    self.listening = NO;
    [self setTitleIcon:NO];
    NSString *wav = self.wavPath;
    [self.recorder stop];
    self.recorder = nil;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 0.25 * NSEC_PER_SEC), dispatch_get_global_queue(0,0), ^{
        NSData *audio = [NSData dataWithContentsOfFile:wav];
        [[NSFileManager defaultManager] removeItemAtPath:wav error:nil];
        if (audio.length < 6000) { NSLog(@"audio too short"); return; }
        [self transcribe:audio];
    });
}

- (void)transcribe:(NSData *)audio {
    if (!self.groqKey) { return; }
    NSString *boundary = [@"----AutoRev" stringByAppendingString:[[NSUUID UUID] UUIDString]];
    NSMutableData *body = [NSMutableData data];
    void (^add)(NSString *) = ^(NSString *s){ [body appendData:[s dataUsingEncoding:NSUTF8StringEncoding]]; };
    add([NSString stringWithFormat:@"--%@\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\n%@\r\n", boundary, kGroqModel]);
    add([NSString stringWithFormat:@"--%@\r\nContent-Disposition: form-data; name=\"response_format\"\r\n\r\njson\r\n", boundary]);
    add([NSString stringWithFormat:@"--%@\r\nContent-Disposition: form-data; name=\"file\"; filename=\"audio.wav\"\r\nContent-Type: audio/wav\r\n\r\n", boundary]);
    [body appendData:audio];
    add([NSString stringWithFormat:@"\r\n--%@--\r\n", boundary]);

    NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:[NSURL URLWithString:@"https://api.groq.com/openai/v1/audio/transcriptions"]];
    req.HTTPMethod = @"POST";
    [req setValue:[NSString stringWithFormat:@"Bearer %@", self.groqKey] forHTTPHeaderField:@"Authorization"];
    [req setValue:[NSString stringWithFormat:@"multipart/form-data; boundary=%@", boundary] forHTTPHeaderField:@"Content-Type"];
    req.HTTPBody = body;

    [[[NSURLSession sharedSession] dataTaskWithRequest:req completionHandler:^(NSData *data, NSURLResponse *resp, NSError *err) {
        if (err || !data) { NSLog(@"groq error: %@", err); return; }
        NSDictionary *j = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
        NSString *text = j[@"text"];
        text = [text stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
        if (!text.length) return;
        NSSet *junk = [NSSet setWithArray:@[@"you", @"bye", @"bye.", @".", @"thank you", @"thanks for watching", @"thank you."]];
        if ([junk containsObject:[text lowercaseString]]) { NSLog(@"dropped hallucination: %@", text); return; }
        [self paste:[text stringByAppendingString:@" "]];
    }] resume];
}

- (void)paste:(NSString *)text {
    dispatch_async(dispatch_get_main_queue(), ^{
        NSPasteboard *pb = [NSPasteboard generalPasteboard];
        NSString *prev = [pb stringForType:NSPasteboardTypeString];
        [pb clearContents];
        [pb setString:text forType:NSPasteboardTypeString];
        CGEventSourceRef src = CGEventSourceCreate(kCGEventSourceStateHIDSystemState);
        CGEventRef down = CGEventCreateKeyboardEvent(src, (CGKeyCode)9, true);  // 9 = 'v'
        CGEventSetFlags(down, kCGEventFlagMaskCommand);
        CGEventRef up = CGEventCreateKeyboardEvent(src, (CGKeyCode)9, false);
        CGEventSetFlags(up, kCGEventFlagMaskCommand);
        CGEventPost(kCGHIDEventTap, down);
        CGEventPost(kCGHIDEventTap, up);
        if (down) CFRelease(down); if (up) CFRelease(up); if (src) CFRelease(src);
        [[NSSound soundNamed:@"Tink"] play];
        if (prev) {
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 0.15 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
                [pb clearContents]; [pb setString:prev forType:NSPasteboardTypeString];
            });
        }
    });
}
@end

static CGEventRef tapCallback(CGEventTapProxy proxy, CGEventType type, CGEventRef event, void *refcon) {
    AppDelegate *self = (__bridge AppDelegate *)refcon;
    if (type == kCGEventTapDisabledByTimeout || type == kCGEventTapDisabledByUserInput) {
        if (self.tap) CGEventTapEnable(self.tap, true);
        return event;
    }
    if (type == kCGEventKeyDown) {
        CGKeyCode kc = (CGKeyCode)CGEventGetIntegerValueField(event, kCGKeyboardEventKeycode);
        CGEventFlags flags = CGEventGetFlags(event);
        if (kc == 49 && (flags & kCGEventFlagMaskAlternate)) {  // 49 = space
            [self toggle];
            return NULL;  // swallow the ⌥Space so it doesn't type a space
        }
    }
    return event;
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        NSApplication *app = [NSApplication sharedApplication];
        [app setActivationPolicy:NSApplicationActivationPolicyAccessory]; // menu-bar only
        AppDelegate *d = [[AppDelegate alloc] init];
        app.delegate = d;
        [app run];
    }
    return 0;
}
