#import <AVKit/AVKit.h>
#import <AppKit/AppKit.h>

#pragma clang diagnostic ignored "-Wdeprecated-declarations"
static AVURLAsset *localAsset(NSURL *url) {
  return [AVURLAsset URLAssetWithURL:url
                             options:@{
                               AVURLAssetReferenceRestrictionsKey :
                                   @(AVAssetReferenceRestrictionForbidAll)
                             }];
}
unsigned char *grove_video_card(const char *path, double *seconds,
                                size_t *length) {
  @autoreleasepool {
    NSURL *url = [NSURL fileURLWithFileSystemRepresentation:path
                                                isDirectory:NO
                                              relativeToURL:nil];
    AVURLAsset *asset = localAsset(url);
    double duration = CMTimeGetSeconds(asset.duration);
    *seconds = isfinite(duration) && duration > 0 ? duration : 0;
    AVAssetImageGenerator *gen =
        [[AVAssetImageGenerator alloc] initWithAsset:asset];
    gen.maximumSize = CGSizeMake(400, 250);
    gen.appliesPreferredTrackTransform = YES;
    CGImageRef frame = [gen
        copyCGImageAtTime:CMTimeMakeWithSeconds(MIN(0.3, *seconds / 2), 600)
               actualTime:NULL
                    error:NULL];
    if (!frame)
      return NULL;
    NSBitmapImageRep *image = [[NSBitmapImageRep alloc] initWithCGImage:frame];
    CGImageRelease(frame);
    NSData *data = [image representationUsingType:NSBitmapImageFileTypeJPEG
                                       properties:@{
                                         NSImageCompressionFactor : @0.75
                                       }];
    if (!data.length)
      return NULL;
    unsigned char *out = malloc(data.length);
    if (out) {
      memcpy(out, data.bytes, data.length);
      *length = data.length;
    }
    return out;
  }
}
void grove_video_free(unsigned char *p) { free(p); }

typedef void (*PlayerEvent)(void *, const char *, int);
@interface GroveVideoPlayer : NSWindowController <NSWindowDelegate>
@property NSArray<NSDictionary *> *paths;
@property NSString *session;
@property id keyMonitor;
@property void *context;
@property PlayerEvent event;

@property NSInteger index;
@property AVPlayerView *viewer;
@property NSTextField *message;
@property NSButton *advance;
@property NSButton *previous;
@property NSButton *next;
@end
static GroveVideoPlayer *currentPlayer;
@implementation GroveVideoPlayer
- (void)loadClip {
  self.event(self.context, [self.paths[self.index][@"id"] UTF8String], -2);
  [self.viewer.player pause];
  NSURL *url = [NSURL fileURLWithPath:self.paths[self.index][@"path"]];
  AVURLAsset *asset = localAsset(url);
  self.window.title = url.lastPathComponent;
  self.previous.enabled = self.index > 0;
  self.next.enabled = self.index + 1 < (NSInteger)self.paths.count;
  if (!asset.playable || ![asset tracksWithMediaType:AVMediaTypeVideo].count) {
    self.viewer.player = nil;
    self.message.stringValue = @"当前系统无法播放此录像，可在 Finder 中查看。";
    return;
  }
  self.message.stringValue =
      [NSString stringWithFormat:@"%ld / %lu", (long)self.index + 1,
                                 (unsigned long)self.paths.count];
  self.viewer.player =
      [AVPlayer playerWithPlayerItem:[AVPlayerItem playerItemWithAsset:asset]];
  [self.viewer.player play];
}
- (void)previousClip:(id)sender {
  if (self.index > 0) {
    self.index--;
    [self loadClip];
  }
}
- (void)nextClip:(id)sender {
  if (self.index + 1 < (NSInteger)self.paths.count) {
    self.index++;
    [self loadClip];
  }
}
- (void)pickRating:(NSSegmentedControl *)sender {
  NSInteger choice = sender.selectedSegment;
  if (choice >= 0)
    self.event(self.context, [self.paths[self.index][@"id"] UTF8String],
               choice == 6 ? -1 : (int)choice);
}
- (void)changeAdvance:(NSButton *)sender {
  self.event(self.context, [self.paths[self.index][@"id"] UTF8String],
             sender.state == NSControlStateValueOn ? -3 : -4);
}
- (void)reveal:(id)sender {
  [[NSWorkspace sharedWorkspace] activateFileViewerSelectingURLs:@[
    [NSURL fileURLWithPath:self.paths[self.index][@"path"]]
  ]];
}
- (NSEvent *)handleKey:(NSEvent *)event {
  if ((event.window != self.window && event.window != self.viewer.window) ||
      (event.modifierFlags &
       (NSEventModifierFlagCommand | NSEventModifierFlagControl |
        NSEventModifierFlagOption)))
    return event;
  NSString *key = event.charactersIgnoringModifiers.lowercaseString;
  if (key.length != 1)
    return event;
  unichar c = [key characterAtIndex:0];
  if (c == 27) {
    [self close];
    return nil;
  }
  if (c == NSLeftArrowFunctionKey || c == NSRightArrowFunctionKey) {
    if (!event.isARepeat) {
      if (c == NSLeftArrowFunctionKey)
        [self previousClip:nil];
      else
        [self nextClip:nil];
    }
  } else if (c == ' ') {
    if (!event.isARepeat) {
      if (self.viewer.player.rate)
        [self.viewer.player pause];
      else
        [self.viewer.player play];
    }
  } else if ((c >= '0' && c <= '5') || c == 'u') {
    if (!event.isARepeat)
      self.event(self.context, [self.paths[self.index][@"id"] UTF8String],
                 c == 'u' ? -1 : c - '0');
  } else
    return event;
  return nil;
}
- (void)windowWillClose:(NSNotification *)notification {
  [self.viewer.player pause];
  self.viewer.player = nil;
  if (self.keyMonitor)
    [NSEvent removeMonitor:self.keyMonitor];
  self.keyMonitor = nil;
  if (self.context) {
    self.event(self.context, [self.paths[self.index][@"id"] UTF8String], -5);
    self.event(self.context, NULL, 0);
  }
  self.context = NULL;
  if (currentPlayer == self)
    currentPlayer = nil;
}
@end
void grove_video_close(void) {
  dispatch_async(dispatch_get_main_queue(), ^{
    [currentPlayer close];
  });
}
void grove_video_rated(const char *session, const char *id, int rating,
                       bool advance, const char *next) {
  NSString *token = @(session), *clip = @(id), *target = next ? @(next) : nil;
  dispatch_async(dispatch_get_main_queue(), ^{
    GroveVideoPlayer *p = currentPlayer;
    if (![p.session isEqual:token] || ![p.paths[p.index][@"id"] isEqual:clip])
      return;
    if (rating == -2) {
      p.message.stringValue = @"评分未保存，请查看资料库提示";
      return;
    }
    p.message.stringValue =
        rating < 0 ? @"已恢复未评分"
                   : [NSString stringWithFormat:@"已保存 · %d 分", rating];
    if (!advance || p.advance.state != NSControlStateValueOn) return;
    if (!target) {
      [p nextClip:nil];
    } else if (!target.length) {
      [p close];
    } else {
      for (NSInteger i = 0; i < (NSInteger)p.paths.count; i++) {
        if ([p.paths[i][@"id"] isEqual:target]) {
          p.index = i;
          [p loadClip];
          return;
        }
      }
      [p close];
    }
  });
}
void grove_video_player(const char *json, size_t index, const char *session,
                        bool autoAdvance, void *context, PlayerEvent callback) {
  NSString *token = @(session);
  NSData *data = [[NSString stringWithUTF8String:json]
      dataUsingEncoding:NSUTF8StringEncoding];
  NSArray *paths = [NSJSONSerialization JSONObjectWithData:data
                                                   options:0
                                                     error:nil];
  dispatch_async(dispatch_get_main_queue(), ^{
    [currentPlayer close];
    NSWindow *w =
        [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 860, 560)
                                    styleMask:NSWindowStyleMaskTitled |
                                              NSWindowStyleMaskClosable |
                                              NSWindowStyleMaskResizable |
                                              NSWindowStyleMaskMiniaturizable
                                      backing:NSBackingStoreBuffered
                                        defer:NO];
    GroveVideoPlayer *p = [[GroveVideoPlayer alloc] initWithWindow:w];
    currentPlayer = p;
    w.delegate = p;
    w.releasedWhenClosed = NO;
    w.minSize = NSMakeSize(660, 320);
    p.paths = paths;
    p.context = context;
    p.event = callback;
    p.session = token;
    __weak GroveVideoPlayer *weakPlayer = p;
    p.keyMonitor = [NSEvent
        addLocalMonitorForEventsMatchingMask:NSEventMaskKeyDown
                                     handler:^NSEvent *(NSEvent *event) {
                                       GroveVideoPlayer *player = weakPlayer;
                                       return player ? [player handleKey:event]
                                                     : event;
                                     }];
    p.index = index;
    p.viewer = [AVPlayerView new];
    p.viewer.controlsStyle = AVPlayerViewControlsStyleFloating;
    p.previous = [NSButton buttonWithTitle:@"上一段"
                                    target:p
                                    action:@selector(previousClip:)];
    p.next = [NSButton buttonWithTitle:@"下一段"
                                target:p
                                action:@selector(nextClip:)];
    p.message = [NSTextField labelWithString:@""];
    NSTextField *hint = [NSTextField
        labelWithString:@"空格 播放/暂停   ← → 切换   0–5 评分   U 清除"];
    hint.textColor = NSColor.secondaryLabelColor;
    hint.font = [NSFont systemFontOfSize:11];
    NSButton *finder = [NSButton buttonWithTitle:@"在 Finder 中显示"
                                          target:p
                                          action:@selector(reveal:)];
    NSStackView *transport = [NSStackView
        stackViewWithViews:@[ p.previous, p.next, p.message, hint, finder ]];
    NSSegmentedControl *ratings = [NSSegmentedControl
        segmentedControlWithLabels:@[
          @"0", @"1", @"2", @"3", @"4", @"5", @"清除"
        ]
                      trackingMode:NSSegmentSwitchTrackingMomentary
                            target:p
                            action:@selector(pickRating:)];
    ratings.accessibilityLabel = @"当前视频评分";
    p.advance = [NSButton checkboxWithTitle:@"评分后下一段"
                                     target:p
                                     action:@selector(changeAdvance:)];
    p.advance.state =
        autoAdvance ? NSControlStateValueOn : NSControlStateValueOff;
    NSStackView *scores = [NSStackView stackViewWithViews:@[
      [NSTextField labelWithString:@"评分"], ratings, p.advance
    ]];
    NSStackView *bar = [NSStackView stackViewWithViews:@[ transport, scores ]];
    bar.orientation = NSUserInterfaceLayoutOrientationVertical;
    NSView *content = w.contentView;
    for (NSView *view in @[ p.viewer, bar ]) {
      view.translatesAutoresizingMaskIntoConstraints = NO;
      [content addSubview:view];
    }
    [NSLayoutConstraint activateConstraints:@[
      [p.viewer.topAnchor constraintEqualToAnchor:content.topAnchor],
      [p.viewer.leadingAnchor constraintEqualToAnchor:content.leadingAnchor],
      [p.viewer.trailingAnchor constraintEqualToAnchor:content.trailingAnchor],
      [p.viewer.bottomAnchor constraintEqualToAnchor:bar.topAnchor constant:-8],
      [bar.centerXAnchor constraintEqualToAnchor:content.centerXAnchor],
      [bar.bottomAnchor constraintEqualToAnchor:content.bottomAnchor
                                       constant:-8]
    ]];
    [p loadClip];
    [w center];
    [p showWindow:nil];
    [w makeKeyAndOrderFront:nil];
  });
}
