// AppDelegate.mm — 洛雪音乐 iOS 版
// 基于官方 lx-music-mobile v1.9.4 的 ios/AppDelegate.mm，
// 补齐 iOS 原生模块（Crypto/UserApi/Utils/Cache），使其可在 iOS 上运行。
// 仅包含官方 JS 调用到的原生模块，未引入第三方分支的功能性模块。

#import "AppDelegate.h"
#import <CommonCrypto/CommonCryptor.h>
#import <CommonCrypto/CommonDigest.h>
#import <React/RCTBridgeModule.h>
#import <React/RCTBundleURLProvider.h>
#import <React/RCTEventEmitter.h>
#import <ReactNativeNavigation/ReactNativeNavigation.h>
#import <Security/Security.h>
#import <AVFoundation/AVFoundation.h>
#import <AVKit/AVKit.h>
#import <CoreMedia/CoreMedia.h>
#import <React/RCTViewManager.h>
#import <React/RCTConvert.h>
#import <Accelerate/Accelerate.h>
#import <MediaPlayer/MediaPlayer.h>
#import <JavaScriptCore/JavaScriptCore.h>
#import <math.h>
#include <alloca.h>
#include <atomic>
#include <algorithm>
#include <memory>
#include <utility>
#include <vector>

static NSData *LXBase64Decode(NSString *value) {
  if (value == nil) return [NSData data];
  return [[NSData alloc] initWithBase64EncodedString:value options:NSDataBase64DecodingIgnoreUnknownCharacters] ?: [NSData data];
}

static NSString *LXBase64Encode(NSData *value) {
  if (value == nil || value.length == 0) return @"";
  return [value base64EncodedStringWithOptions:0];
}

static NSData *LXDERLength(NSUInteger length) {
  if (length < 0x80) {
    uint8_t value = (uint8_t)length;
    return [NSData dataWithBytes:&value length:1];
  }

  uint8_t lengthBytes[sizeof(NSUInteger)] = { 0 };
  NSUInteger index = sizeof(NSUInteger);
  NSUInteger value = length;
  while (value > 0) {
    index -= 1;
    lengthBytes[index] = (uint8_t)(value & 0xFF);
    value >>= 8;
  }

  uint8_t prefix = (uint8_t)(0x80 | (sizeof(NSUInteger) - index));
  NSMutableData *data = [NSMutableData dataWithBytes:&prefix length:1];
  [data appendBytes:&lengthBytes[index] length:sizeof(NSUInteger) - index];
  return data;
}

static NSData *LXDERWrap(uint8_t tag, NSData *value) {
  NSMutableData *data = [NSMutableData dataWithBytes:&tag length:1];
  [data appendData:LXDERLength(value.length)];
  [data appendData:value];
  return data;
}

static BOOL LXReadASN1Length(NSData *data, NSUInteger *index, NSUInteger *length) {
  if (*index >= data.length) return NO;

  const uint8_t *bytes = (const uint8_t *)data.bytes;
  uint8_t byte = bytes[*index];
  *index += 1;

  if ((byte & 0x80) == 0) {
    *length = byte;
    return *index + *length <= data.length;
  }

  NSUInteger byteCount = byte & 0x7F;
  if (byteCount == 0 || *index + byteCount > data.length) return NO;

  NSUInteger value = 0;
  for (NSUInteger i = 0; i < byteCount; i++) {
    value = (value << 8) | bytes[*index + i];
  }
  *index += byteCount;
  *length = value;
  return *index + *length <= data.length;
}

static NSData *LXRSAPublicKeyAlgorithmIdentifier(void) {
  static const uint8_t bytes[] = {
    0x30, 0x0D,
    0x06, 0x09,
    0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x01, 0x01,
    0x05, 0x00,
  };
  return [NSData dataWithBytes:bytes length:sizeof(bytes)];
}

static NSData *LXWrapRSAPublicKey(NSData *publicKeyData) {
  NSMutableData *bitStringValue = [NSMutableData dataWithBytes:"\x00" length:1];
  [bitStringValue appendData:publicKeyData];

  NSMutableData *sequence = [NSMutableData dataWithData:LXRSAPublicKeyAlgorithmIdentifier()];
  [sequence appendData:LXDERWrap(0x03, bitStringValue)];
  return LXDERWrap(0x30, sequence);
}

static NSData *LXWrapRSAPrivateKey(NSData *privateKeyData) {
  static const uint8_t versionBytes[] = { 0x02, 0x01, 0x00 };
  NSData *version = [NSData dataWithBytes:versionBytes length:sizeof(versionBytes)];

  NSMutableData *sequence = [NSMutableData dataWithData:version];
  [sequence appendData:LXRSAPublicKeyAlgorithmIdentifier()];
  [sequence appendData:LXDERWrap(0x04, privateKeyData)];
  return LXDERWrap(0x30, sequence);
}

static NSData *LXStripPublicKeyHeader(NSData *data) {
  if (data.length < 1) return data;

  const uint8_t *bytes = (const uint8_t *)data.bytes;
  NSUInteger index = 0;
  NSUInteger length = 0;

  if (bytes[index] != 0x30) return data;
  index += 1;
  if (!LXReadASN1Length(data, &index, &length)) return data;
  if (index >= data.length) return data;
  if (bytes[index] == 0x02) return data;

  if (bytes[index] != 0x30) return data;
  index += 1;
  if (!LXReadASN1Length(data, &index, &length)) return data;
  index += length;
  if (index >= data.length || bytes[index] != 0x03) return data;

  index += 1;
  if (!LXReadASN1Length(data, &index, &length)) return data;
  if (index >= data.length || bytes[index] != 0x00) return data;
  index += 1;
  if (index > data.length) return data;

  return [data subdataWithRange:NSMakeRange(index, data.length - index)];
}

static NSData *LXStripPrivateKeyHeader(NSData *data) {
  if (data.length < 1) return data;

  const uint8_t *bytes = (const uint8_t *)data.bytes;
  NSUInteger index = 0;
  NSUInteger length = 0;

  if (bytes[index] != 0x30) return data;
  index += 1;
  if (!LXReadASN1Length(data, &index, &length)) return data;
  if (index >= data.length || bytes[index] != 0x02) return data;

  index += 1;
  if (!LXReadASN1Length(data, &index, &length)) return data;
  index += length;
  if (index >= data.length) return data;
  if (bytes[index] == 0x02) return data;
  if (bytes[index] != 0x30) return data;

  index += 1;
  if (!LXReadASN1Length(data, &index, &length)) return data;
  index += length;
  if (index >= data.length || bytes[index] != 0x04) return data;

  index += 1;
  if (!LXReadASN1Length(data, &index, &length)) return data;
  if (index + length > data.length) return data;

  return [data subdataWithRange:NSMakeRange(index, length)];
}

static NSError *LXError(NSString *code, NSString *message) {
  return [NSError errorWithDomain:@"CryptoModule" code:0 userInfo:@{
    NSLocalizedDescriptionKey: message,
    @"code": code,
  }];
}

static double LXClampDouble(double value, double minValue, double maxValue) {
  if (value < minValue) return minValue;
  if (value > maxValue) return maxValue;
  return value;
}

static UIColor *LXColorFromString(NSString *value, UIColor *fallback) {
  if (![value isKindOfClass:[NSString class]] || value.length == 0) return fallback;
  NSString *text = [[value stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]] lowercaseString];

  if ([text hasPrefix:@"#"]) {
    NSString *hex = [text substringFromIndex:1];
    unsigned long long hexValue = 0;
    if (![[NSScanner scannerWithString:hex] scanHexLongLong:&hexValue]) return fallback;

    if (hex.length == 6) {
      return [UIColor colorWithRed:((hexValue >> 16) & 0xFF) / 255.0
                             green:((hexValue >> 8) & 0xFF) / 255.0
                              blue:(hexValue & 0xFF) / 255.0
                             alpha:1];
    }
    if (hex.length == 8) {
      return [UIColor colorWithRed:((hexValue >> 24) & 0xFF) / 255.0
                             green:((hexValue >> 16) & 0xFF) / 255.0
                              blue:((hexValue >> 8) & 0xFF) / 255.0
                             alpha:(hexValue & 0xFF) / 255.0];
    }
    return fallback;
  }

  NSRegularExpression *regex = [NSRegularExpression regularExpressionWithPattern:@"rgba?\\s*\\(([^\\)]+)\\)" options:0 error:nil];
  NSTextCheckingResult *match = [regex firstMatchInString:text options:0 range:NSMakeRange(0, text.length)];
  if (match == nil || match.numberOfRanges < 2) return fallback;

  NSString *params = [text substringWithRange:[match rangeAtIndex:1]];
  NSArray<NSString *> *parts = [params componentsSeparatedByString:@","];
  if (parts.count < 3) return fallback;

  CGFloat rgba[4] = { 0, 0, 0, 1 };
  for (NSInteger i = 0; i < MIN(parts.count, 4); i++) {
    NSString *component = [parts[i] stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
    rgba[i] = i == 3 ? MAX(MIN(component.doubleValue, 1), 0) : MAX(MIN(component.doubleValue / 255.0, 1), 0);
  }
  return [UIColor colorWithRed:rgba[0] green:rgba[1] blue:rgba[2] alpha:rgba[3]];
}

static BOOL LXColorNeedsDarkText(UIColor *color) {
  CGFloat red = 0;
  CGFloat green = 0;
  CGFloat blue = 0;
  CGFloat alpha = 0;
  if (![color getRed:&red green:&green blue:&blue alpha:&alpha]) return YES;
  CGFloat luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  return luminance > 0.62;
}

static SecKeyRef LXCreateRSAKey(NSData *data, CFTypeRef keyClass, NSError **error) {
  NSData *normalizedData = CFEqual(keyClass, kSecAttrKeyClassPublic)
    ? LXStripPublicKeyHeader(data)
    : LXStripPrivateKeyHeader(data);

  NSDictionary *attributes = @{
    (__bridge id)kSecAttrKeyType: (__bridge id)kSecAttrKeyTypeRSA,
    (__bridge id)kSecAttrKeyClass: (__bridge id)keyClass,
  };

  CFErrorRef cfError = NULL;
  SecKeyRef key = SecKeyCreateWithData((__bridge CFDataRef)normalizedData, (__bridge CFDictionaryRef)attributes, &cfError);
  if (cfError != NULL) {
    if (error != NULL) *error = CFBridgingRelease(cfError);
    else CFRelease(cfError);
  }
  return key;
}

static SecKeyAlgorithm LXRSAAlgorithm(NSString *padding) {
  if ([padding isEqualToString:@"RSA/ECB/OAEPWithSHA1AndMGF1Padding"]) {
    return kSecKeyAlgorithmRSAEncryptionOAEPSHA1;
  }
  return kSecKeyAlgorithmRSAEncryptionRaw;
}

static NSDictionary *LXGenerateRSAKeyPair(NSError **error) {
  CFErrorRef cfError = NULL;
  NSDictionary *attributes = @{
    (__bridge id)kSecAttrKeyType: (__bridge id)kSecAttrKeyTypeRSA,
    (__bridge id)kSecAttrKeySizeInBits: @2048,
  };

  SecKeyRef privateKey = SecKeyCreateRandomKey((__bridge CFDictionaryRef)attributes, &cfError);
  if (privateKey == NULL) {
    if (error != NULL && cfError != NULL) *error = CFBridgingRelease(cfError);
    return nil;
  }

  SecKeyRef publicKey = SecKeyCopyPublicKey(privateKey);
  NSData *publicKeyData = (__bridge_transfer NSData *)SecKeyCopyExternalRepresentation(publicKey, &cfError);
  if (publicKeyData == nil) {
    if (error != NULL && cfError != NULL) *error = CFBridgingRelease(cfError);
    if (publicKey != NULL) CFRelease(publicKey);
    CFRelease(privateKey);
    return nil;
  }

  NSData *privateKeyData = (__bridge_transfer NSData *)SecKeyCopyExternalRepresentation(privateKey, &cfError);
  if (privateKeyData == nil) {
    if (error != NULL && cfError != NULL) *error = CFBridgingRelease(cfError);
    if (publicKey != NULL) CFRelease(publicKey);
    CFRelease(privateKey);
    return nil;
  }

  NSDictionary *result = @{
    @"publicKey": LXBase64Encode(LXWrapRSAPublicKey(publicKeyData)),
    @"privateKey": LXBase64Encode(LXWrapRSAPrivateKey(privateKeyData)),
  };

  if (publicKey != NULL) CFRelease(publicKey);
  CFRelease(privateKey);
  return result;
}

static NSString *LXRSAEncrypt(NSString *decryptedBase64, NSString *publicKeyBase64, NSString *padding, NSError **error) {
  SecKeyRef key = LXCreateRSAKey(LXBase64Decode(publicKeyBase64), kSecAttrKeyClassPublic, error);
  if (key == NULL) return nil;

  NSData *plainData = LXBase64Decode(decryptedBase64);
  SecKeyAlgorithm algorithm = LXRSAAlgorithm(padding);
  // NoPadding（Raw）：Java 会把短数据左补零到密钥长度，苹果的 Raw 要求输入刚好
  // 等于密钥长度，短了会直接报错。自定义音源可能按 Java 习惯传短数据，这里补齐。
  if (algorithm == kSecKeyAlgorithmRSAEncryptionRaw) {
    size_t blockSize = SecKeyGetBlockSize(key);
    if (plainData.length < blockSize) {
      NSMutableData *padded = [NSMutableData dataWithLength:blockSize - plainData.length];
      [padded appendData:plainData];
      plainData = padded;
    }
  }
  if (!SecKeyIsAlgorithmSupported(key, kSecKeyOperationTypeEncrypt, algorithm)) {
    if (error != NULL) *error = LXError(@"rsa_encrypt", @"Unsupported RSA encryption algorithm");
    CFRelease(key);
    return nil;
  }

  CFErrorRef cfError = NULL;
  NSData *encryptedData = (__bridge_transfer NSData *)SecKeyCreateEncryptedData(key, algorithm, (__bridge CFDataRef)plainData, &cfError);
  CFRelease(key);

  if (encryptedData == nil) {
    if (error != NULL && cfError != NULL) *error = CFBridgingRelease(cfError);
    return nil;
  }

  return LXBase64Encode(encryptedData);
}

static NSString *LXRSADecrypt(NSString *encryptedBase64, NSString *privateKeyBase64, NSString *padding, NSError **error) {
  SecKeyRef key = LXCreateRSAKey(LXBase64Decode(privateKeyBase64), kSecAttrKeyClassPrivate, error);
  if (key == NULL) return nil;

  NSData *encryptedData = LXBase64Decode(encryptedBase64);
  SecKeyAlgorithm algorithm = LXRSAAlgorithm(padding);
  if (!SecKeyIsAlgorithmSupported(key, kSecKeyOperationTypeDecrypt, algorithm)) {
    if (error != NULL) *error = LXError(@"rsa_decrypt", @"Unsupported RSA decryption algorithm");
    CFRelease(key);
    return nil;
  }

  CFErrorRef cfError = NULL;
  NSData *decryptedData = (__bridge_transfer NSData *)SecKeyCreateDecryptedData(key, algorithm, (__bridge CFDataRef)encryptedData, &cfError);
  CFRelease(key);

  if (decryptedData == nil) {
    if (error != NULL && cfError != NULL) *error = CFBridgingRelease(cfError);
    return nil;
  }

  NSString *result = [[NSString alloc] initWithData:decryptedData encoding:NSUTF8StringEncoding];
  return result ?: @"";
}

static NSString *LXAES(NSString *dataBase64, NSString *keyBase64, NSString *ivBase64, NSString *mode, CCOperation operation, NSError **error) {
  NSData *data = LXBase64Decode(dataBase64);
  NSData *key = LXBase64Decode(keyBase64);
  NSData *iv = LXBase64Decode(ivBase64);

  if (key.length == 0) {
    if (error != NULL) *error = LXError(@"aes_key", @"Missing AES key");
    return nil;
  }

  BOOL isCBC = [mode isEqualToString:@"AES/CBC/PKCS7Padding"];
  // Android uses Cipher.getInstance("AES") for this mode, which applies ECB with PKCS padding.
  // Match that behavior on iOS so encrypted requests produce the same payloads cross-platform.
  BOOL usesAndroidCompatibleECBPadding = [mode isEqualToString:@"AES"];
  CCOptions options = 0;
  if (isCBC || usesAndroidCompatibleECBPadding) options |= kCCOptionPKCS7Padding;
  if (!isCBC) options |= kCCOptionECBMode;

  char ivBuffer[kCCBlockSizeAES128] = { 0 };
  if (isCBC && iv.length > 0) {
    [iv getBytes:ivBuffer length:MIN(iv.length, sizeof(ivBuffer))];
  }

  size_t outputLength = data.length + kCCBlockSizeAES128;
  NSMutableData *output = [NSMutableData dataWithLength:outputLength];
  size_t moved = 0;

  CCCryptorStatus status = CCCrypt(
    operation,
    kCCAlgorithmAES,
    options,
    key.bytes,
    key.length,
    isCBC ? ivBuffer : NULL,
    data.bytes,
    data.length,
    output.mutableBytes,
    output.length,
    &moved
  );

  if (status != kCCSuccess) {
    if (error != NULL) *error = LXError(@"aes", [NSString stringWithFormat:@"AES operation failed: %d", status]);
    return nil;
  }

  output.length = moved;
  if (operation == kCCEncrypt) return LXBase64Encode(output);

  NSString *result = [[NSString alloc] initWithData:output encoding:NSUTF8StringEncoding];
  return result ?: @"";
}

static NSString *LXSHA1(NSString *value) {
  NSData *data = [value dataUsingEncoding:NSUTF8StringEncoding] ?: [NSData data];
  unsigned char digest[CC_SHA1_DIGEST_LENGTH];
  CC_SHA1(data.bytes, (CC_LONG)data.length, digest);

  NSMutableString *hash = [NSMutableString stringWithCapacity:CC_SHA1_DIGEST_LENGTH * 2];
  for (NSInteger i = 0; i < CC_SHA1_DIGEST_LENGTH; i++) {
    [hash appendFormat:@"%02x", digest[i]];
  }
  return hash;
}

static NSString *LXJSONString(id value) {
  if (value == nil || value == (id)kCFNull) return nil;
  if ([value isKindOfClass:[NSString class]]) return value;
  NSData *data = [NSJSONSerialization dataWithJSONObject:value options:NSJSONWritingFragmentsAllowed error:nil];
  if (!data) return nil;
  return [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
}

static NSString *LXJoinJSArguments(NSArray<JSValue *> *arguments) {
  NSMutableArray<NSString *> *parts = [NSMutableArray arrayWithCapacity:arguments.count];
  for (JSValue *value in arguments) {
    if (value.isUndefined || value.isNull) {
      [parts addObject:@"null"];
      continue;
    }
    NSString *text = value.toString;
    [parts addObject:text ?: @"null"];
  }
  return [parts componentsJoinedByString:@" "];
}

static NSArray<NSString *> *LXCacheDirectories(void) {
  NSMutableArray<NSString *> *paths = [NSMutableArray array];
  NSString *cachePath = NSSearchPathForDirectoriesInDomains(NSCachesDirectory, NSUserDomainMask, YES).firstObject;
  if (cachePath.length) [paths addObject:cachePath];
  NSString *tempPath = NSTemporaryDirectory();
  if (tempPath.length && ![paths containsObject:tempPath]) [paths addObject:tempPath];
  return paths;
}

static BOOL LXShouldSkipManagedCacheEntry(NSString *relativePath) {
  if (!relativePath.length) return NO;
  return [relativePath isEqualToString:@"TrackPlayer"] || [relativePath hasPrefix:@"TrackPlayer/"];
}

static unsigned long long LXDirectorySize(NSString *directoryPath) {
  if (!directoryPath.length) return 0;

  NSFileManager *fileManager = [NSFileManager defaultManager];
  BOOL isDirectory = NO;
  if (![fileManager fileExistsAtPath:directoryPath isDirectory:&isDirectory] || !isDirectory) return 0;

  unsigned long long total = 0;
  NSDirectoryEnumerator *enumerator = [fileManager enumeratorAtPath:directoryPath];
  for (NSString *itemPath in enumerator) {
    if (LXShouldSkipManagedCacheEntry(itemPath)) {
      [enumerator skipDescendants];
      continue;
    }
    NSString *fullPath = [directoryPath stringByAppendingPathComponent:itemPath];
    NSDictionary *attributes = [fileManager attributesOfItemAtPath:fullPath error:nil];
    if ([attributes[NSFileType] isEqualToString:NSFileTypeDirectory]) continue;
    total += [attributes[NSFileSize] unsignedLongLongValue];
  }
  return total;
}

static BOOL LXClearDirectoryContents(NSString *directoryPath, NSError **error) {
  if (!directoryPath.length) return YES;

  NSFileManager *fileManager = [NSFileManager defaultManager];
  NSArray<NSString *> *contents = [fileManager contentsOfDirectoryAtPath:directoryPath error:error];
  if (contents == nil) return NO;

  for (NSString *name in contents) {
    if (LXShouldSkipManagedCacheEntry(name)) continue;
    NSString *fullPath = [directoryPath stringByAppendingPathComponent:name];
    if (![fileManager removeItemAtPath:fullPath error:error]) return NO;
  }
  return YES;
}

static NSURLSessionDataTask *LXNowPlayingArtworkTask = nil;
static NSMutableDictionary *LXNowPlayingInfoCache = nil;
static NSString *LXNowPlayingArtworkPath = nil;
static NSUInteger LXNowPlayingArtworkRequestId = 0;
// 长音频路由策略重申：TrackPlayer setupPlayer/播放时会用不带
// routeSharingPolicy 的 setCategory 覆盖，picker view 创建时设一次不够。
// 启动、picker 创建、弹框呈现前各重申一次。
static void LXEnsureLongFormAudioSession(void) {
  AVAudioSession *session = [AVAudioSession sharedInstance];
  if (session.routeSharingPolicy != AVAudioSessionRouteSharingPolicyLongFormAudio) {
    [session setCategory:AVAudioSessionCategoryPlayback
                    mode:AVAudioSessionModeDefault
           routeSharingPolicy:AVAudioSessionRouteSharingPolicyLongFormAudio
                 options:session.categoryOptions
                   error:nil];
  }
}
static MPNowPlayingPlaybackState LXNowPlayingState = MPNowPlayingPlaybackStateStopped;
static BOOL LXIsReceivingRemoteControlEvents = NO;
static NSString * const LXTrackPlayerLifecycleNotificationName = @"LXTrackPlayerLifecycle";
static id LXTrackPlayerLifecycleObserver = nil;
static id LXNowPlayingApplicationObserver = nil;
static NSString * const LXRemoteCommandNotificationName = @"LXRemoteCommand";
static BOOL LXRemoteCommandHandlersInstalled = NO;

static void LXBeginReceivingRemoteControlEvents(void);
static void LXEndReceivingRemoteControlEvents(void);

static void LXPostRemoteCommandNotification(NSString *command, NSDictionary *extra) {
  NSMutableDictionary *userInfo = [NSMutableDictionary dictionaryWithDictionary:extra ?: @{}];
  if (command.length) userInfo[@"command"] = command;
  [[NSNotificationCenter defaultCenter] postNotificationName:LXRemoteCommandNotificationName object:nil userInfo:userInfo];
}

static MPRemoteCommandHandlerStatus LXHandleRemoteCommandEvent(NSString *command) {
  LXPostRemoteCommandNotification(command, nil);
  return MPRemoteCommandHandlerStatusSuccess;
}

static MPRemoteCommandHandlerStatus LXHandleRemoteChangePlaybackPositionEvent(MPChangePlaybackPositionCommandEvent *event) {
  LXPostRemoteCommandNotification(@"seek", @{
    @"position": @(event.positionTime),
  });
  return MPRemoteCommandHandlerStatusSuccess;
}

static NSMutableDictionary *LXNowPlayingMutableInfo(void) {
  if (LXNowPlayingInfoCache == nil) LXNowPlayingInfoCache = [NSMutableDictionary dictionary];
  return LXNowPlayingInfoCache;
}

static void LXInstallRemoteCommandHandlers(void) {
  if (LXRemoteCommandHandlersInstalled) return;

  MPRemoteCommandCenter *commandCenter = [MPRemoteCommandCenter sharedCommandCenter];
  [commandCenter.playCommand addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent * _Nonnull event) {
    return LXHandleRemoteCommandEvent(@"play");
  }];
  [commandCenter.pauseCommand addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent * _Nonnull event) {
    return LXHandleRemoteCommandEvent(@"pause");
  }];
  [commandCenter.togglePlayPauseCommand addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent * _Nonnull event) {
    return LXHandleRemoteCommandEvent(@"toggle");
  }];
  [commandCenter.nextTrackCommand addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent * _Nonnull event) {
    return LXHandleRemoteCommandEvent(@"next");
  }];
  [commandCenter.previousTrackCommand addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent * _Nonnull event) {
    return LXHandleRemoteCommandEvent(@"previous");
  }];
  [commandCenter.changePlaybackPositionCommand addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent * _Nonnull event) {
    if (![event isKindOfClass:[MPChangePlaybackPositionCommandEvent class]]) return MPRemoteCommandHandlerStatusCommandFailed;
    return LXHandleRemoteChangePlaybackPositionEvent((MPChangePlaybackPositionCommandEvent *)event);
  }];
  LXRemoteCommandHandlersInstalled = YES;
}

static void LXSyncRemoteCommandAvailability(void) {
  LXInstallRemoteCommandHandlers();

  MPRemoteCommandCenter *commandCenter = [MPRemoteCommandCenter sharedCommandCenter];
  BOOL hasInfo = LXNowPlayingInfoCache.count > 0;
  if (!hasInfo) {
    commandCenter.playCommand.enabled = NO;
    commandCenter.pauseCommand.enabled = NO;
    commandCenter.togglePlayPauseCommand.enabled = NO;
    commandCenter.nextTrackCommand.enabled = NO;
    commandCenter.previousTrackCommand.enabled = NO;
    commandCenter.changePlaybackPositionCommand.enabled = NO;
    LXEndReceivingRemoteControlEvents();
    return;
  }

  BOOL isPlaying = LXNowPlayingState == MPNowPlayingPlaybackStatePlaying;
  commandCenter.playCommand.enabled = !isPlaying;
  commandCenter.pauseCommand.enabled = isPlaying;
  // 控制中心合并的「播放/暂停」按钮对应 togglePlayPauseCommand，必须启用，否则按钮灰置不可点
  commandCenter.togglePlayPauseCommand.enabled = YES;
  commandCenter.nextTrackCommand.enabled = YES;
  commandCenter.previousTrackCommand.enabled = YES;
  commandCenter.changePlaybackPositionCommand.enabled = YES;
  LXBeginReceivingRemoteControlEvents();
}

static void LXApplyNowPlayingInfo(void) {
  MPNowPlayingInfoCenter *center = [MPNowPlayingInfoCenter defaultCenter];
  center.nowPlayingInfo = LXNowPlayingInfoCache.count ? [LXNowPlayingInfoCache copy] : nil;
  if (@available(iOS 13.0, *)) {
    center.playbackState = LXNowPlayingState;
  }
  LXSyncRemoteCommandAvailability();
}

static void LXBeginReceivingRemoteControlEvents(void) {
  dispatch_async(dispatch_get_main_queue(), ^{
    if (LXIsReceivingRemoteControlEvents) return;
    [UIApplication.sharedApplication beginReceivingRemoteControlEvents];
    LXIsReceivingRemoteControlEvents = YES;
  });
}

static void LXEndReceivingRemoteControlEvents(void) {
  dispatch_async(dispatch_get_main_queue(), ^{
    if (!LXIsReceivingRemoteControlEvents) return;
    [UIApplication.sharedApplication endReceivingRemoteControlEvents];
    LXIsReceivingRemoteControlEvents = NO;
  });
}

static void LXCancelNowPlayingArtworkTask(void) {
  if (LXNowPlayingArtworkTask != nil) {
    [LXNowPlayingArtworkTask cancel];
    LXNowPlayingArtworkTask = nil;
  }
}

static void LXApplyNowPlayingArtwork(UIImage *image, NSUInteger requestId) {
  if (image == nil) return;

  dispatch_async(dispatch_get_main_queue(), ^{
    if (requestId != LXNowPlayingArtworkRequestId) return;
    NSMutableDictionary *info = LXNowPlayingMutableInfo();
    MPMediaItemArtwork *artwork = [[MPMediaItemArtwork alloc] initWithBoundsSize:image.size requestHandler:^UIImage * _Nonnull(CGSize size) {
      return image;
    }];
    info[MPMediaItemPropertyArtwork] = artwork;
    LXApplyNowPlayingInfo();
  });
}

static void LXSetNowPlayingArtwork(NSString *artworkPath) {
  NSMutableDictionary *info = LXNowPlayingMutableInfo();
  BOOL hasArtwork = info[MPMediaItemPropertyArtwork] != nil;
  if (!artworkPath.length && LXNowPlayingArtworkPath == nil && !hasArtwork) return;
  if (artworkPath.length && [artworkPath isEqualToString:LXNowPlayingArtworkPath] && (hasArtwork || LXNowPlayingArtworkTask != nil)) return;

  LXCancelNowPlayingArtworkTask();
  LXNowPlayingArtworkRequestId += 1;
  [info removeObjectForKey:MPMediaItemPropertyArtwork];
  LXNowPlayingArtworkPath = artworkPath.length ? [artworkPath copy] : nil;
  LXApplyNowPlayingInfo();

  if (!artworkPath.length) return;

  NSUInteger requestId = LXNowPlayingArtworkRequestId;
  void (^setArtwork)(UIImage *) = ^(UIImage *image) {
    LXApplyNowPlayingArtwork(image, requestId);
  };

  if ([artworkPath hasPrefix:@"http://"] || [artworkPath hasPrefix:@"https://"]) {
    NSURL *url = [NSURL URLWithString:artworkPath];
    if (url == nil) return;
    LXNowPlayingArtworkTask = [[NSURLSession sharedSession] dataTaskWithURL:url completionHandler:^(NSData * _Nullable data, NSURLResponse * _Nullable response, NSError * _Nullable error) {
      if (error != nil || data.length == 0) return;
      UIImage *image = [UIImage imageWithData:data];
      setArtwork(image);
    }];
    [LXNowPlayingArtworkTask resume];
    return;
  }

  UIImage *image = [UIImage imageWithContentsOfFile:artworkPath];
  setArtwork(image);
}

static NSNumber *LXDefaultNowPlayingRate(void) {
  switch (LXNowPlayingState) {
    case MPNowPlayingPlaybackStatePlaying:
      return @1;
    case MPNowPlayingPlaybackStatePaused:
    case MPNowPlayingPlaybackStateStopped:
    default:
      return @0;
  }
}

static NSNumber *LXCurrentNowPlayingRate(void) {
  NSNumber *rate = [LXNowPlayingInfoCache[MPNowPlayingInfoPropertyPlaybackRate] isKindOfClass:[NSNumber class]] ? LXNowPlayingInfoCache[MPNowPlayingInfoPropertyPlaybackRate] : nil;
  return rate ?: LXDefaultNowPlayingRate();
}

static NSNumber *LXNowPlayingDefaultPlaybackRateValue(void) {
  return @1;
}

static void LXSetNowPlayingPlaybackState(MPNowPlayingPlaybackState state, NSDictionary *options) {
  LXNowPlayingState = state;

  // 播放事件可能早于歌曲元数据到达。不要把只有 playbackRate、没有标题的
  // 空字典发布给 MPNowPlayingInfoCenter：iOS 27 Beta 7 会把它识别成“未在播放”，
  // 且后续补写元数据不一定重新显示控制中心媒体卡片。先缓存状态，等
  // LXSetNowPlayingInfo 写入有效标题后再统一发布。
  NSString *existingTitle = [LXNowPlayingInfoCache[MPMediaItemPropertyTitle] isKindOfClass:[NSString class]]
    ? LXNowPlayingInfoCache[MPMediaItemPropertyTitle]
    : nil;
  if (existingTitle.length == 0) return;

  NSMutableDictionary *info = LXNowPlayingMutableInfo();
  NSDictionary *stateOptions = options ?: @{};
  NSNumber *elapsedTime = [stateOptions[@"elapsedTime"] isKindOfClass:[NSNumber class]] ? stateOptions[@"elapsedTime"] : nil;
  NSNumber *playbackRate = [stateOptions[@"playbackRate"] isKindOfClass:[NSNumber class]] ? stateOptions[@"playbackRate"] : nil;

  if (elapsedTime != nil) info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = elapsedTime;
  else if (state == MPNowPlayingPlaybackStateStopped) info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = @0;

  info[MPNowPlayingInfoPropertyPlaybackRate] = playbackRate ?: LXDefaultNowPlayingRate();
  info[MPNowPlayingInfoPropertyDefaultPlaybackRate] = LXNowPlayingDefaultPlaybackRateValue();
  LXApplyNowPlayingInfo();
}

static void LXClearNowPlayingInfo(void) {
  LXCancelNowPlayingArtworkTask();
  LXNowPlayingArtworkRequestId += 1;
  LXNowPlayingArtworkPath = nil;
  LXNowPlayingInfoCache = nil;
  LXNowPlayingState = MPNowPlayingPlaybackStateStopped;
  LXApplyNowPlayingInfo();
}

static void LXHandleTrackPlayerLifecycleNotification(NSNotification *notification) {
  NSDictionary *userInfo = [notification.userInfo isKindOfClass:[NSDictionary class]] ? notification.userInfo : @{};
  NSString *event = [userInfo[@"event"] isKindOfClass:[NSString class]] ? userInfo[@"event"] : @"";
  NSNumber *position = [userInfo[@"position"] isKindOfClass:[NSNumber class]] ? userInfo[@"position"] : nil;

  if ([event isEqualToString:@"destroy"] || [event isEqualToString:@"reset"]) {
    LXClearNowPlayingInfo();
    return;
  }

  if (LXNowPlayingInfoCache.count == 0) return;

  if ([event isEqualToString:@"seek"]) {
    LXSetNowPlayingPlaybackState(LXNowPlayingState, @{
      @"elapsedTime": position ?: @0,
      @"playbackRate": LXCurrentNowPlayingRate(),
    });
    return;
  }
}

static void LXRegisterTrackPlayerLifecycleObserver(void) {
  if (LXTrackPlayerLifecycleObserver == nil) {
    LXTrackPlayerLifecycleObserver = [[NSNotificationCenter defaultCenter] addObserverForName:LXTrackPlayerLifecycleNotificationName object:nil queue:[NSOperationQueue mainQueue] usingBlock:^(NSNotification * _Nonnull note) {
      LXHandleTrackPlayerLifecycleNotification(note);
    }];
  }

  if (LXNowPlayingApplicationObserver == nil) {
    LXNowPlayingApplicationObserver = [[NSNotificationCenter defaultCenter] addObserverForName:UIApplicationDidBecomeActiveNotification object:nil queue:[NSOperationQueue mainQueue] usingBlock:^(NSNotification * _Nonnull note) {
      if (LXNowPlayingInfoCache.count == 0) return;
      // iOS 27 Beta 7 可能在应用切换/控制中心展开后丢弃当前媒体会话；
      // 重新提交缓存并同步状态可让控制中心恢复歌曲信息和播放按钮。
      LXApplyNowPlayingInfo();
    }];
  }
}

static void LXSetNowPlayingInfo(NSDictionary *metadata) {
  NSMutableDictionary *info = LXNowPlayingMutableInfo();

  NSString *title = [metadata[@"title"] isKindOfClass:[NSString class]] ? metadata[@"title"] : nil;
  NSString *artist = [metadata[@"artist"] isKindOfClass:[NSString class]] ? metadata[@"artist"] : nil;
  NSString *album = [metadata[@"album"] isKindOfClass:[NSString class]] ? metadata[@"album"] : nil;
  NSNumber *duration = [metadata[@"duration"] isKindOfClass:[NSNumber class]] ? metadata[@"duration"] : nil;
  NSNumber *elapsedTime = [metadata[@"elapsedTime"] isKindOfClass:[NSNumber class]] ? metadata[@"elapsedTime"] : nil;
  NSNumber *playbackRate = [metadata[@"playbackRate"] isKindOfClass:[NSNumber class]] ? metadata[@"playbackRate"] : nil;

  if (title != nil) info[MPMediaItemPropertyTitle] = title;
  if (artist != nil) info[MPMediaItemPropertyArtist] = artist;
  if (album != nil) info[MPMediaItemPropertyAlbumTitle] = album;
  if (duration != nil) info[MPMediaItemPropertyPlaybackDuration] = duration;
  if (elapsedTime != nil) info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = elapsedTime;
  info[MPNowPlayingInfoPropertyPlaybackRate] = playbackRate ?: info[MPNowPlayingInfoPropertyPlaybackRate] ?: LXDefaultNowPlayingRate();
  info[MPNowPlayingInfoPropertyDefaultPlaybackRate] = info[MPNowPlayingInfoPropertyDefaultPlaybackRate] ?: LXNowPlayingDefaultPlaybackRateValue();

  // 仅当调用方显式携带 artwork 字段时才更新封面。蓝牙歌词 / 逐行歌词更新只传
  // { artist: 歌词 }（不含 artwork 键），若仍触发 LXSetNowPlayingArtwork(@"") 会把
  // 控制中心 / 锁屏封面擦除，表现为“播放中封面闪烁/消失”。不携带时仅重应用信息即可。
  if (metadata[@"artwork"] != nil) {
    NSString *artworkPath = [metadata[@"artwork"] isKindOfClass:[NSString class]] ? metadata[@"artwork"] : @"";
    LXSetNowPlayingArtwork(artworkPath);
  } else {
    LXApplyNowPlayingInfo();
  }
}

@interface UserApiModule : RCTEventEmitter<RCTBridgeModule>
@property (nonatomic, strong) JSContext *jsContext;
@property (nonatomic, strong) dispatch_queue_t scriptQueue;
@property (nonatomic, copy) NSString *scriptKey;
@property (nonatomic, assign) BOOL initSent;
@property (nonatomic, assign) BOOL hasListeners;
@property (nonatomic, strong) NSDictionary *scriptInfo;
@end

@implementation UserApiModule

RCT_EXPORT_MODULE();

+ (BOOL)requiresMainQueueSetup {
  return NO;
}

- (instancetype)init {
  self = [super init];
  if (self != nil) {
    _scriptQueue = dispatch_queue_create("cn.toside.music.mobile.userapi", DISPATCH_QUEUE_SERIAL);
  }
  return self;
}

- (NSArray<NSString *> *)supportedEvents {
  return @[ @"api-action" ];
}

- (void)startObserving {
  self.hasListeners = YES;
}

- (void)stopObserving {
  self.hasListeners = NO;
}

- (void)emitLogWithType:(NSString *)type message:(NSString *)message {
  if (!self.hasListeners) return;
  dispatch_async(dispatch_get_main_queue(), ^{
    [self sendEventWithName:@"api-action" body:@{
      @"action": @"log",
      @"type": type ?: @"log",
      @"log": message ?: @"",
    }];
  });
}

- (void)emitAction:(NSString *)action dataString:(NSString *)dataString errorMessage:(NSString *)errorMessage {
  if (!self.hasListeners) return;
  NSMutableDictionary *body = [NSMutableDictionary dictionaryWithObject:action forKey:@"action"];
  if (dataString != nil) body[@"data"] = dataString;
  if (errorMessage != nil) body[@"errorMessage"] = errorMessage;
  dispatch_async(dispatch_get_main_queue(), ^{
    [self sendEventWithName:@"api-action" body:body];
  });
}

- (NSString *)loadPreloadScript {
  NSString *path = [[NSBundle mainBundle] pathForResource:@"user-api-preload" ofType:@"js"];
  if (!path.length) return nil;
  return [NSString stringWithContentsOfFile:path encoding:NSUTF8StringEncoding error:nil];
}

- (void)emitInitFailed:(NSString *)message {
  NSDictionary *data = @{
    @"info": [NSNull null],
    @"status": @NO,
    @"errorMessage": message ?: @"Create JavaScript Env Failed",
  };
  [self emitAction:@"init" dataString:LXJSONString(data) errorMessage:(message ?: @"Create JavaScript Env Failed")];
  [self emitLogWithType:@"error" message:(message ?: @"Create JavaScript Env Failed")];
}

- (void)destroyContext {
  self.jsContext = nil;
  self.scriptKey = nil;
  self.initSent = NO;
  self.scriptInfo = nil;
}

- (void)callJSAction:(NSString *)action data:(id)data {
  if (self.jsContext == nil) return;
  JSValue *nativeCall = self.jsContext[@"__lx_native__"];
  if (nativeCall == nil || nativeCall.isUndefined) return;

  NSMutableArray *arguments = [NSMutableArray arrayWithObjects:self.scriptKey ?: @"", action ?: @"", nil];
  if (data != nil) {
    NSString *jsonString = [data isKindOfClass:[NSString class]] ? data : LXJSONString(data);
    if (jsonString != nil) [arguments addObject:jsonString];
  }
  [nativeCall callWithArguments:arguments];
}

- (BOOL)createJSEnv:(NSDictionary *)scriptInfo error:(NSString **)errorMessage {
  self.scriptKey = NSUUID.UUID.UUIDString;
  self.scriptInfo = scriptInfo;
  self.initSent = NO;
  JSContext *context = [[JSContext alloc] init];
  self.jsContext = context;

  __weak UserApiModule *weakSelf = self;
  __block NSString *lastException = nil;
  context.exceptionHandler = ^(JSContext *ctx, JSValue *exception) {
    ctx.exception = exception;
    lastException = exception.toString ?: @"Unknown JavaScript exception";
    [weakSelf emitLogWithType:@"error" message:[NSString stringWithFormat:@"Call script error: %@", lastException]];
  };

  context[@"globalThis"] = context.globalObject;
  context[@"window"] = context.globalObject;
  context[@"self"] = context.globalObject;
  context[@"global"] = context.globalObject;

  JSValue *console = [JSValue valueWithNewObjectInContext:context];
  console[@"log"] = ^{ [weakSelf emitLogWithType:@"log" message:LXJoinJSArguments([JSContext currentArguments])]; };
  console[@"info"] = ^{ [weakSelf emitLogWithType:@"info" message:LXJoinJSArguments([JSContext currentArguments])]; };
  console[@"warn"] = ^{ [weakSelf emitLogWithType:@"warn" message:LXJoinJSArguments([JSContext currentArguments])]; };
  console[@"error"] = ^{ [weakSelf emitLogWithType:@"error" message:LXJoinJSArguments([JSContext currentArguments])]; };
  context[@"console"] = console;

  context[@"__lx_native_call__"] = ^id(NSString *key, NSString *action, NSString *data) {
    if (![weakSelf.scriptKey isEqualToString:key]) return nil;
    if ([action isEqualToString:@"init"]) {
      if (weakSelf.initSent) return nil;
      weakSelf.initSent = YES;
    }
    [weakSelf emitAction:action dataString:data errorMessage:nil];
    return nil;
  };

  context[@"__lx_native_call__utils_str2b64"] = ^NSString *(NSString *input) {
    NSData *data = [input dataUsingEncoding:NSUTF8StringEncoding] ?: [NSData data];
    return [data base64EncodedStringWithOptions:0];
  };

  context[@"__lx_native_call__utils_b642buf"] = ^NSString *(NSString *input) {
    NSData *data = [[NSData alloc] initWithBase64EncodedString:input options:NSDataBase64DecodingIgnoreUnknownCharacters] ?: [NSData data];
    NSMutableArray<NSNumber *> *result = [NSMutableArray arrayWithCapacity:data.length];
    const unsigned char *bytes = (const unsigned char *)data.bytes;
    for (NSUInteger index = 0; index < data.length; index++) {
      [result addObject:@((NSInteger)bytes[index])];
    }
    return LXJSONString(result) ?: @"[]";
  };

  context[@"__lx_native_call__utils_str2md5"] = ^NSString *(NSString *input) {
    NSString *decoded = [input stringByRemovingPercentEncoding] ?: input ?: @"";
    NSData *data = [decoded dataUsingEncoding:NSUTF8StringEncoding] ?: [NSData data];
    unsigned char digest[CC_MD5_DIGEST_LENGTH];
    CC_MD5(data.bytes, (CC_LONG)data.length, digest);
    NSMutableString *hash = [NSMutableString stringWithCapacity:CC_MD5_DIGEST_LENGTH * 2];
    for (NSInteger i = 0; i < CC_MD5_DIGEST_LENGTH; i++) {
      [hash appendFormat:@"%02x", digest[i]];
    }
    return hash;
  };

  context[@"__lx_native_call__utils_aes_encrypt"] = ^NSString *(NSString *text, NSString *key, NSString *iv, NSString *mode) {
    NSError *error = nil;
    NSString *result = LXAES(text ?: @"", key ?: @"", iv ?: @"", mode ?: @"", kCCEncrypt, &error);
    if (result == nil) NSLog(@"[LX] aes_encrypt failed: %@", error.localizedDescription ?: @"unknown error");
    return result ?: @"";
  };

  context[@"__lx_native_call__utils_rsa_encrypt"] = ^NSString *(NSString *text, NSString *key, NSString *padding) {
    NSError *error = nil;
    NSString *result = LXRSAEncrypt(text ?: @"", key ?: @"", padding ?: @"", &error);
    if (result == nil) NSLog(@"[LX] rsa_encrypt failed: %@", error.localizedDescription ?: @"unknown error");
    return result ?: @"";
  };

  context[@"__lx_native_call__set_timeout"] = ^id(NSNumber *identifier, NSNumber *timeout) {
    // 记下安排定时器时的 scriptKey：切换音源后旧定时器到点时，校验对不上就丢掉，
    // 免得按编号误触发新脚本里编号相同的定时器。
    NSString *timerScriptKey = weakSelf.scriptKey;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(MAX(timeout.doubleValue, 0) * NSEC_PER_MSEC)), weakSelf.scriptQueue, ^{
      if (![weakSelf.scriptKey isEqualToString:timerScriptKey]) return;
      [weakSelf callJSAction:@"__set_timeout__" data:identifier ?: @0];
    });
    return nil;
  };

  NSString *preloadScript = [self loadPreloadScript];
  if (!preloadScript.length) {
    if (errorMessage != NULL) *errorMessage = @"create JavaScript Env failed";
    return NO;
  }

  [context evaluateScript:preloadScript];
  if (lastException.length) {
    if (errorMessage != NULL) *errorMessage = lastException;
    return NO;
  }

  JSValue *setup = context[@"lx_setup"];
  [setup callWithArguments:@[
    self.scriptKey ?: @"",
    scriptInfo[@"id"] ?: @"",
    scriptInfo[@"name"] ?: @"Unknown",
    scriptInfo[@"description"] ?: @"",
    scriptInfo[@"version"] ?: @"",
    scriptInfo[@"author"] ?: @"",
    scriptInfo[@"homepage"] ?: @"",
    scriptInfo[@"script"] ?: @"",
  ]];
  if (lastException.length) {
    if (errorMessage != NULL) *errorMessage = lastException;
    return NO;
  }
  return YES;
}

RCT_EXPORT_METHOD(loadScript:(NSDictionary *)data) {
  dispatch_async(self.scriptQueue, ^{
    [self destroyContext];
    NSString *errorMessage = nil;
    if (![self createJSEnv:data error:&errorMessage]) {
      [self emitInitFailed:errorMessage];
      return;
    }

    __weak UserApiModule *weakSelf = self;
    __block NSString *lastException = nil;
    self.jsContext.exceptionHandler = ^(JSContext *ctx, JSValue *exception) {
      ctx.exception = exception;
      lastException = exception.toString ?: @"Unknown JavaScript exception";
      [weakSelf emitLogWithType:@"error" message:[NSString stringWithFormat:@"Call script error: %@", lastException]];
    };

    [self.jsContext evaluateScript:data[@"script"] ?: @""];
    if (lastException.length) {
      [weakSelf callJSAction:@"__run_error__" data:nil];
      if (!weakSelf.initSent) {
        weakSelf.initSent = YES;
        [weakSelf emitInitFailed:lastException];
      }
    }
  });
}

RCT_EXPORT_METHOD(sendAction:(NSString *)action info:(NSString *)info) {
  dispatch_async(self.scriptQueue, ^{
    if (self.jsContext == nil) return;
    [self callJSAction:action data:info];
  });
}

RCT_EXPORT_METHOD(destroy) {
  dispatch_async(self.scriptQueue, ^{
    [self destroyContext];
  });
}

@end
@interface CacheModule : NSObject<RCTBridgeModule>
@end

@implementation CacheModule

RCT_EXPORT_MODULE();

+ (BOOL)requiresMainQueueSetup {
  return NO;
}

RCT_REMAP_METHOD(getAppCacheSize, getAppCacheSizeWithResolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
    unsigned long long total = 0;
    for (NSString *path in LXCacheDirectories()) {
      total += LXDirectorySize(path);
    }
    resolve(@((double)total));
  });
}

RCT_REMAP_METHOD(clearAppCache, clearAppCacheWithResolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
    NSError *error = nil;
    for (NSString *path in LXCacheDirectories()) {
      if (!LXClearDirectoryContents(path, &error)) {
        reject(@"clear_cache_failed", error.localizedDescription ?: @"Failed to clear app cache", error);
        return;
      }
    }
    [[NSURLCache sharedURLCache] removeAllCachedResponses];
    resolve(nil);
  });
}

@end
@interface UtilsModule : RCTEventEmitter<RCTBridgeModule>
@property (nonatomic, assign) BOOL hasListeners;
@end

@implementation UtilsModule

RCT_EXPORT_MODULE();

+ (BOOL)requiresMainQueueSetup {
  return YES;
}

- (instancetype)init {
  self = [super init];
  if (self != nil) {
    [[NSNotificationCenter defaultCenter] addObserver:self
                                             selector:@selector(handleAudioRouteChange:)
                                                 name:AVAudioSessionRouteChangeNotification
                                               object:[AVAudioSession sharedInstance]];
    [[NSNotificationCenter defaultCenter] addObserver:self
                                             selector:@selector(handleRemoteCommandNotification:)
                                                 name:LXRemoteCommandNotificationName
                                               object:nil];
  }
  return self;
}

- (void)dealloc {
  [[NSNotificationCenter defaultCenter] removeObserver:self];
}

- (NSArray<NSString *> *)supportedEvents {
  return @[ @"headphones-disconnected", @"remote-command", @"screen-state", @"screen-size-changed" ];
}

- (void)startObserving {
  self.hasListeners = YES;
}

- (void)stopObserving {
  self.hasListeners = NO;
}

- (BOOL)shouldEmitHeadphonesDisconnectedForPreviousRoute:(AVAudioSessionRouteDescription *)route {
  for (AVAudioSessionPortDescription *output in route.outputs) {
    NSString *portType = output.portType;
    if ([portType isEqualToString:AVAudioSessionPortHeadphones] ||
        [portType isEqualToString:AVAudioSessionPortBluetoothA2DP] ||
        [portType isEqualToString:AVAudioSessionPortBluetoothHFP] ||
        [portType isEqualToString:AVAudioSessionPortBluetoothLE]) {
      return YES;
    }
  }
  return NO;
}

- (void)handleAudioRouteChange:(NSNotification *)notification {
  if (!self.hasListeners) return;

  NSDictionary *userInfo = notification.userInfo;
  if (userInfo == nil) return;

  NSNumber *reasonValue = userInfo[AVAudioSessionRouteChangeReasonKey];
  if (reasonValue == nil || [reasonValue unsignedIntegerValue] != AVAudioSessionRouteChangeReasonOldDeviceUnavailable) return;

  AVAudioSessionRouteDescription *previousRoute = userInfo[AVAudioSessionRouteChangePreviousRouteKey];
  if (previousRoute == nil || ![self shouldEmitHeadphonesDisconnectedForPreviousRoute:previousRoute]) return;

  dispatch_async(dispatch_get_main_queue(), ^{
    [self sendEventWithName:@"headphones-disconnected" body:nil];
  });
}

- (void)handleRemoteCommandNotification:(NSNotification *)notification {
  if (!self.hasListeners) return;

  NSDictionary *userInfo = [notification.userInfo isKindOfClass:[NSDictionary class]] ? notification.userInfo : @{};
  NSString *command = [userInfo[@"command"] isKindOfClass:[NSString class]] ? userInfo[@"command"] : @"";
  if (!command.length) return;

  NSMutableDictionary *body = [NSMutableDictionary dictionaryWithDictionary:userInfo];
  body[@"command"] = command;

  dispatch_async(dispatch_get_main_queue(), ^{
    [self sendEventWithName:@"remote-command" body:body];
  });
}

RCT_EXPORT_METHOD(exitApp) {
  dispatch_async(dispatch_get_main_queue(), ^{
    exit(0);
  });
}

// 屏幕常亮：播放歌词/横屏详情页时保持屏幕不熄灭（idleTimerDisabled）
RCT_EXPORT_METHOD(screenkeepAwake) {
  dispatch_async(dispatch_get_main_queue(), ^{
    [UIApplication sharedApplication].idleTimerDisabled = YES;
  });
}

RCT_EXPORT_METHOD(screenUnkeepAwake) {
  dispatch_async(dispatch_get_main_queue(), ^{
    [UIApplication sharedApplication].idleTimerDisabled = NO;
  });
}

@end
@interface CryptoModule : NSObject<RCTBridgeModule>
@end

@implementation CryptoModule

RCT_EXPORT_MODULE();

+ (BOOL)requiresMainQueueSetup {
  return NO;
}

RCT_REMAP_METHOD(generateRsaKey, generateRsaKeyWithResolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  NSError *error = nil;
  NSDictionary *keyPair = LXGenerateRSAKeyPair(&error);
  if (keyPair == nil) {
    reject(@"generate_rsa_key", error.localizedDescription ?: @"Failed to generate RSA key pair", error);
    return;
  }
  resolve(keyPair);
}

RCT_REMAP_METHOD(rsaEncrypt, rsaEncrypt:(NSString *)text key:(NSString *)key padding:(NSString *)padding resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  NSError *error = nil;
  NSString *result = LXRSAEncrypt(text, key, padding, &error);
  if (result == nil) {
    reject(@"rsa_encrypt", error.localizedDescription ?: @"RSA encrypt failed", error);
    return;
  }
  resolve(result);
}

RCT_REMAP_METHOD(rsaDecrypt, rsaDecrypt:(NSString *)text key:(NSString *)key padding:(NSString *)padding resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  NSError *error = nil;
  NSString *result = LXRSADecrypt(text, key, padding, &error);
  if (result == nil) {
    reject(@"rsa_decrypt", error.localizedDescription ?: @"RSA decrypt failed", error);
    return;
  }
  resolve(result);
}

RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(rsaEncryptSync:(NSString *)text key:(NSString *)key padding:(NSString *)padding) {
  NSError *error = nil;
  NSString *result = LXRSAEncrypt(text, key, padding, &error);
  if (result == nil) NSLog(@"[LX] rsaEncryptSync failed: %@", error.localizedDescription ?: @"unknown error");
  return result ?: @"";
}

RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(rsaDecryptSync:(NSString *)text key:(NSString *)key padding:(NSString *)padding) {
  NSError *error = nil;
  NSString *result = LXRSADecrypt(text, key, padding, &error);
  if (result == nil) NSLog(@"[LX] rsaDecryptSync failed: %@", error.localizedDescription ?: @"unknown error");
  return result ?: @"";
}

RCT_REMAP_METHOD(aesEncrypt, aesEncrypt:(NSString *)text key:(NSString *)key iv:(NSString *)iv mode:(NSString *)mode resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  NSError *error = nil;
  NSString *result = LXAES(text, key, iv, mode, kCCEncrypt, &error);
  if (result == nil) {
    reject(@"aes_encrypt", error.localizedDescription ?: @"AES encrypt failed", error);
    return;
  }
  resolve(result);
}

RCT_REMAP_METHOD(aesDecrypt, aesDecrypt:(NSString *)text key:(NSString *)key iv:(NSString *)iv mode:(NSString *)mode resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  NSError *error = nil;
  NSString *result = LXAES(text, key, iv, mode, kCCDecrypt, &error);
  if (result == nil) {
    reject(@"aes_decrypt", error.localizedDescription ?: @"AES decrypt failed", error);
    return;
  }
  resolve(result);
}

RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(aesEncryptSync:(NSString *)text key:(NSString *)key iv:(NSString *)iv mode:(NSString *)mode) {
  NSError *error = nil;
  NSString *result = LXAES(text, key, iv, mode, kCCEncrypt, &error);
  if (result == nil) NSLog(@"[LX] aesEncryptSync failed: %@", error.localizedDescription ?: @"unknown error");
  return result ?: @"";
}

RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(aesDecryptSync:(NSString *)text key:(NSString *)key iv:(NSString *)iv mode:(NSString *)mode) {
  NSError *error = nil;
  NSString *result = LXAES(text, key, iv, mode, kCCDecrypt, &error);
  if (result == nil) NSLog(@"[LX] aesDecryptSync failed: %@", error.localizedDescription ?: @"unknown error");
  return result ?: @"";
}

RCT_REMAP_METHOD(sha1, sha1:(NSString *)input resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  resolve(LXSHA1(input ?: @""));
}

@end
// UIScene 生命周期适配（iOS 27 SDK 构建强制要求）：
// 窗口由 SceneDelegate 创建，再交给 RNN 启动；业务模块不变。
@interface LXSceneDelegate : UIResponder <UIWindowSceneDelegate>
@property (nonatomic, strong) UIWindow *window;
@end

@interface AppDelegate (LXSceneBootstrap)
- (void)lx_bootstrapWithWindow:(UIWindow *)window;
@end

static NSDictionary *LXStoredLaunchOptions = nil;
static BOOL LXBootstrapped = NO;

@implementation AppDelegate

- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)launchOptions
{
  LXEnsureLongFormAudioSession();
  LXRegisterTrackPlayerLifecycleObserver();
  LXStoredLaunchOptions = launchOptions;
  self.initialProps = @{};
  // 窗口与 RNN 启动移到 SceneDelegate 的 willConnectTo，
  // 否则 iOS 27 SDK 构建的包启动即被系统杀掉（NoSceneLifecycleAdoption）。
  return YES;
}

- (void)lx_bootstrapWithWindow:(UIWindow *)window
{
  if (LXBootstrapped) return;
  LXBootstrapped = YES;
  self.window = window;
  RCTBridge *bridge = [[RCTBridge alloc] initWithDelegate:self launchOptions:LXStoredLaunchOptions];
  [ReactNativeNavigation bootstrapWithBridge:bridge];
}

- (UISceneConfiguration *)application:(UIApplication *)application
    configurationForConnectingSceneSession:(UISceneSession *)connectingSceneSession
                                   options:(UISceneConnectionOptions *)options
{
  UISceneConfiguration *config = [[UISceneConfiguration alloc] initWithName:@"Default Configuration"
                                                                sessionRole:connectingSceneSession.role];
  config.delegateClass = [LXSceneDelegate class];
  return config;
}

- (NSArray<id<RCTBridgeModule>> *)extraModulesForBridge:(RCTBridge *)bridge {
  return [ReactNativeNavigation extraModulesForBridge:bridge];
}

- (NSURL *)sourceURLForBridge:(RCTBridge *)bridge
{
  return [self getBundleURL];
}

- (NSURL *)getBundleURL
{
#if DEBUG
  return [[RCTBundleURLProvider sharedSettings] jsBundleURLForBundleRoot:@"index"];
#else
  return [[NSBundle mainBundle] URLForResource:@"main" withExtension:@"jsbundle"];
#endif
}

@end

@implementation LXSceneDelegate

- (void)scene:(UIScene *)scene
    willConnectToSession:(UISceneSession *)session
                 options:(UISceneConnectionOptions *)connectionOptions
{
  if (![scene isKindOfClass:[UIWindowScene class]]) return;
  UIWindow *window = [[UIWindow alloc] initWithWindowScene:(UIWindowScene *)scene];
  self.window = window;
  AppDelegate *appDelegate = (AppDelegate *)UIApplication.sharedApplication.delegate;
  [appDelegate lx_bootstrapWithWindow:window];
  [window makeKeyAndVisible];
}

@end

// ============================================================================
// FileSystemModule — iOS 原生实现（对应 lyswhut/react-native-file-system）
//
// 背景：react-native-file-system 这个库只有 Android 原生代码，它的 podspec
// 声明了 ios/**/*.{h,m,mm}，但仓库里根本没有 ios/ 目录，所以 pod install 后
// 是一个空 pod，JS 侧 NativeModules.FileSystemModule 为 undefined，
// 启动时 Dirs = FileSystemModule.getConstants() 直接抛错导致应用无法使用。
// 这里在 App 内直接实现一个同名原生模块，用 NSFileManager / CommonCrypto /
// zlib 实现与 Android 版相同的接口，JS 代码一行不用改。
//
// 注意：
// - Android 专属的文档树/文件选择器（openDocumentTree / openDocument，基于
//   Android Storage Access Framework）在 iOS 上没有等价物，这里直接 reject。
// - getPersistedUriPermissions 返回空数组；SDCardDir 用 DocumentDir 代替。
// - getExternalStoragePaths 在 iOS 上返回 [DocumentDir]（不可移除）或 []（可移除）。
// ============================================================================

#import <zlib.h>

@interface FileSystemModule : NSObject <RCTBridgeModule>
@end

@implementation FileSystemModule

RCT_EXPORT_MODULE();

+ (BOOL)requiresMainQueueSetup {
  return NO;
}

- (NSDictionary *)constantsToExport {
  NSArray *caches = NSSearchPathForDirectoriesInDomains(NSCachesDirectory, NSUserDomainMask, YES);
  NSArray *docs = NSSearchPathForDirectoriesInDomains(NSDocumentDirectory, NSUserDomainMask, YES);
  NSString *cacheDir = caches.firstObject ?: @"";
  NSString *docDir = docs.firstObject ?: @"";
  NSString *bundleDir = [[NSBundle mainBundle] bundlePath] ?: @"";
  return @{
    @"CacheDir": cacheDir,
    @"DatabaseDir": docDir,
    @"DocumentDir": docDir,
    @"MainBundleDir": bundleDir,
    @"SDCardDir": docDir,
  };
}

#pragma mark - helpers

- (NSString *)mimeTypeForPath:(NSString *)path {
  NSString *ext = [[path pathExtension] lowercaseString];
  if (ext.length == 0) return @"application/octet-stream";
  static NSDictionary *map = nil;
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    map = @{
      @"mp3": @"audio/mpeg",
      @"flac": @"audio/flac",
      @"wav": @"audio/wav",
      @"m4a": @"audio/mp4",
      @"aac": @"audio/aac",
      @"ogg": @"audio/ogg",
      @"opus": @"audio/opus",
      @"wma": @"audio/x-ms-wma",
      @"ape": @"audio/ape",
      @"mid": @"audio/midi",
      @"midi": @"audio/midi",
      @"jpg": @"image/jpeg",
      @"jpeg": @"image/jpeg",
      @"png": @"image/png",
      @"gif": @"image/gif",
      @"webp": @"image/webp",
      @"bmp": @"image/bmp",
      @"heic": @"image/heic",
      @"json": @"application/json",
      @"txt": @"text/plain",
      @"log": @"text/plain",
      @"lrc": @"text/plain",
      @"xml": @"text/xml",
      @"html": @"text/html",
      @"htm": @"text/html",
      @"css": @"text/css",
      @"js": @"application/javascript",
      @"zip": @"application/zip",
      @"gz": @"application/gzip",
      @"pdf": @"application/pdf",
      @"mp4": @"video/mp4",
      @"mov": @"video/quicktime",
      @"mkv": @"video/x-matroska",
    };
  });
  NSString *type = map[ext];
  return type ?: @"application/octet-stream";
}

- (NSDictionary *)fileInfoForPath:(NSString *)path {
  NSFileManager *fm = [NSFileManager defaultManager];
  BOOL isDir = NO;
  BOOL exists = [fm fileExistsAtPath:path isDirectory:&isDir];
  NSString *name = [path lastPathComponent];
  NSDictionary *attrs = exists ? [fm attributesOfItemAtPath:path error:nil] : nil;
  unsigned long long size = 0;
  double lastModified = 0;
  if (attrs) {
    size = [attrs[NSFileSize] unsignedLongLongValue];
    NSDate *date = attrs[NSFileModificationDate];
    if (date) lastModified = [date timeIntervalSince1970] * 1000.0;
  }
  BOOL isFile = exists && !isDir;
  id mimeType = [NSNull null];
  if (isFile) mimeType = [self mimeTypeForPath:path];
  return @{
    @"path": path ?: @"",
    @"name": name ?: @"",
    @"isDirectory": @(isDir),
    @"isFile": @(isFile),
    @"mimeType": mimeType,
    @"size": @(isFile ? size : 0),
    @"lastModified": @(lastModified),
    @"canRead": @([fm isReadableFileAtPath:path]),
  };
}

- (void)reject:(RCTPromiseRejectBlock)reject withMessage:(NSString *)message {
  if (reject) reject(@"ERROR", message ?: @"unknown error", nil);
}

- (void)reject:(RCTPromiseRejectBlock)reject withError:(NSError *)error {
  if (reject) reject(@"ERROR", error.localizedDescription ?: @"unknown error", error);
}

- (NSData *)gzipData:(NSData *)data {
  if (data.length == 0) return data;
  z_stream strm;
  memset(&strm, 0, sizeof(strm));
  if (deflateInit2(&strm, Z_DEFAULT_COMPRESSION, Z_DEFLATED, 15 + 16, 8, Z_DEFAULT_STRATEGY) != Z_OK) return nil;
  NSMutableData *out = [NSMutableData dataWithLength:deflateBound(&strm, (uLong)data.length)];
  strm.next_in = (Bytef *)data.bytes;
  strm.avail_in = (uInt)data.length;
  strm.next_out = (Bytef *)out.mutableBytes;
  strm.avail_out = (uInt)out.length;
  int status = deflate(&strm, Z_FINISH);
  out.length = strm.total_out;
  deflateEnd(&strm);
  if (status != Z_STREAM_END) return nil;
  return out;
}

- (NSData *)unGzipData:(NSData *)data {
  if (data.length == 0) return data;
  z_stream strm;
  memset(&strm, 0, sizeof(strm));
  if (inflateInit2(&strm, 15 + 16) != Z_OK) return nil;
  NSMutableData *out = [NSMutableData dataWithLength:data.length * 4 + 1024];
  strm.next_in = (Bytef *)data.bytes;
  strm.avail_in = (uInt)data.length;
  int status = Z_OK;
  while (status == Z_OK) {
    if (strm.total_out >= out.length) [out increaseLengthBy:data.length * 2 + 1024];
    strm.next_out = (Bytef *)out.mutableBytes + strm.total_out;
    strm.avail_out = (uInt)(out.length - strm.total_out);
    status = inflate(&strm, Z_NO_FLUSH);
  }
  out.length = strm.total_out;
  inflateEnd(&strm);
  if (status != Z_STREAM_END) return nil;
  return out;
}

- (NSString *)hexDigestForData:(NSData *)data algorithm:(NSString *)algorithm {
  unsigned char digest[CC_SHA512_DIGEST_LENGTH];
  NSUInteger length = 0;
  if ([algorithm isEqualToString:@"md5"]) {
    CC_MD5(data.bytes, (CC_LONG)data.length, digest);
    length = CC_MD5_DIGEST_LENGTH;
  } else if ([algorithm isEqualToString:@"sha1"]) {
    CC_SHA1(data.bytes, (CC_LONG)data.length, digest);
    length = CC_SHA1_DIGEST_LENGTH;
  } else if ([algorithm isEqualToString:@"sha224"]) {
    CC_SHA224(data.bytes, (CC_LONG)data.length, digest);
    length = CC_SHA224_DIGEST_LENGTH;
  } else if ([algorithm isEqualToString:@"sha256"]) {
    CC_SHA256(data.bytes, (CC_LONG)data.length, digest);
    length = CC_SHA256_DIGEST_LENGTH;
  } else if ([algorithm isEqualToString:@"sha384"]) {
    CC_SHA384(data.bytes, (CC_LONG)data.length, digest);
    length = CC_SHA384_DIGEST_LENGTH;
  } else if ([algorithm isEqualToString:@"sha512"]) {
    CC_SHA512(data.bytes, (CC_LONG)data.length, digest);
    length = CC_SHA512_DIGEST_LENGTH;
  } else {
    return nil;
  }
  NSMutableString *hex = [NSMutableString stringWithCapacity:length * 2];
  for (NSUInteger i = 0; i < length; i++) [hex appendFormat:@"%02x", digest[i]];
  return hex;
}

#pragma mark - FileSystem methods

RCT_EXPORT_METHOD(ls:(NSString *)path
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  NSFileManager *fm = [NSFileManager defaultManager];
  BOOL isDir = NO;
  if (![fm fileExistsAtPath:path isDirectory:&isDir] || !isDir) {
    [self reject:reject withMessage:@"path is not a directory"];
    return;
  }
  NSError *error = nil;
  NSArray *contents = [fm contentsOfDirectoryAtPath:path error:&error];
  if (error) {
    [self reject:reject withError:error];
    return;
  }
  NSMutableArray *result = [NSMutableArray array];
  for (NSString *name in contents) {
    NSString *child = [path stringByAppendingPathComponent:name];
    [result addObject:[self fileInfoForPath:child]];
  }
  resolve(result);
}

RCT_EXPORT_METHOD(readFile:(NSString *)path
                  encoding:(NSString *)encoding
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  NSData *data = [NSData dataWithContentsOfFile:path options:NSDataReadingMappedIfSafe error:nil];
  if (!data) {
    [self reject:reject withMessage:@"failed to read file"];
    return;
  }
  if ([encoding isEqualToString:@"base64"]) {
    resolve([data base64EncodedStringWithOptions:0]);
  } else {
    NSString *str = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    resolve(str ?: @"");
  }
}

RCT_EXPORT_METHOD(writeFile:(NSString *)path
                  data:(NSString *)data
                  encoding:(NSString *)encoding
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  NSData *bytes = nil;
  if ([encoding isEqualToString:@"base64"]) {
    bytes = [[NSData alloc] initWithBase64EncodedString:data options:NSDataBase64DecodingIgnoreUnknownCharacters];
  } else {
    bytes = [data dataUsingEncoding:NSUTF8StringEncoding];
  }
  if (!bytes) {
    [self reject:reject withMessage:@"failed to encode data"];
    return;
  }
  NSString *parent = [path stringByDeletingLastPathComponent];
  NSError *error = nil;
  [[NSFileManager defaultManager] createDirectoryAtPath:parent withIntermediateDirectories:YES attributes:nil error:nil];
  BOOL ok = [bytes writeToFile:path options:NSDataWritingAtomic error:&error];
  if (!ok) {
    [self reject:reject withError:error];
    return;
  }
  resolve([NSNull null]);
}

RCT_EXPORT_METHOD(appendFile:(NSString *)path
                  data:(NSString *)data
                  encoding:(NSString *)encoding
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  NSData *bytes = nil;
  if ([encoding isEqualToString:@"base64"]) {
    bytes = [[NSData alloc] initWithBase64EncodedString:data options:NSDataBase64DecodingIgnoreUnknownCharacters];
  } else {
    bytes = [data dataUsingEncoding:NSUTF8StringEncoding];
  }
  if (!bytes) {
    [self reject:reject withMessage:@"failed to encode data"];
    return;
  }
  NSFileManager *fm = [NSFileManager defaultManager];
  NSString *parent = [path stringByDeletingLastPathComponent];
  [fm createDirectoryAtPath:parent withIntermediateDirectories:YES attributes:nil error:nil];
  if (![fm fileExistsAtPath:path]) {
    NSError *error = nil;
    BOOL ok = [bytes writeToFile:path options:NSDataWritingAtomic error:&error];
    if (!ok) {
      [self reject:reject withError:error];
      return;
    }
    resolve([NSNull null]);
    return;
  }
  NSFileHandle *handle = [NSFileHandle fileHandleForWritingAtPath:path];
  if (!handle) {
    [self reject:reject withMessage:@"failed to open file for appending"];
    return;
  }
  @try {
    [handle seekToEndOfFile];
    [handle writeData:bytes];
  } @catch (NSException *e) {
    [handle closeFile];
    [self reject:reject withMessage:e.reason];
    return;
  }
  [handle closeFile];
  resolve([NSNull null]);
}

RCT_EXPORT_METHOD(mkdir:(NSString *)path
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  NSError *error = nil;
  [[NSFileManager defaultManager] createDirectoryAtPath:path withIntermediateDirectories:YES attributes:nil error:&error];
  if (error) {
    [self reject:reject withError:error];
    return;
  }
  resolve([self fileInfoForPath:path]);
}

// 下载目录排除 iCloud 备份（下载的歌不占 iCloud 空间）
RCT_EXPORT_METHOD(setExcludedFromBackup:(NSString *)path
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  NSURL *url = [NSURL fileURLWithPath:path];
  NSError *error = nil;
  BOOL ok = [url setResourceValue:@YES forKey:NSURLIsExcludedFromBackupKey error:&error];
  if (ok) {
    resolve(@YES);
  } else {
    reject(@"E_EXCLUDE_BACKUP", @"setExcludedFromBackup failed", error);
  }
}

RCT_EXPORT_METHOD(stat:(NSString *)path
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  resolve([self fileInfoForPath:path]);
}

RCT_EXPORT_METHOD(exists:(NSString *)path
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  BOOL exists = [[NSFileManager defaultManager] fileExistsAtPath:path];
  resolve(@(exists));
}

RCT_EXPORT_METHOD(unlink:(NSString *)path
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  NSError *error = nil;
  [[NSFileManager defaultManager] removeItemAtPath:path error:&error];
  if (error) {
    [self reject:reject withError:error];
    return;
  }
  resolve([NSNull null]);
}

RCT_EXPORT_METHOD(cp:(NSString *)fromPath
                  toPath:(NSString *)toPath
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  NSFileManager *fm = [NSFileManager defaultManager];
  NSString *parent = [toPath stringByDeletingLastPathComponent];
  [fm createDirectoryAtPath:parent withIntermediateDirectories:YES attributes:nil error:nil];
  if ([fm fileExistsAtPath:toPath]) {
    [fm removeItemAtPath:toPath error:nil];
  }
  NSError *error = nil;
  BOOL ok = [fm copyItemAtPath:fromPath toPath:toPath error:&error];
  if (!ok) {
    [self reject:reject withError:error];
    return;
  }
  resolve([NSNull null]);
}

RCT_EXPORT_METHOD(mv:(NSString *)fromPath
                  toPath:(NSString *)toPath
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  NSFileManager *fm = [NSFileManager defaultManager];
  NSString *parent = [toPath stringByDeletingLastPathComponent];
  [fm createDirectoryAtPath:parent withIntermediateDirectories:YES attributes:nil error:nil];
  if ([fm fileExistsAtPath:toPath]) {
    [fm removeItemAtPath:toPath error:nil];
  }
  NSError *error = nil;
  BOOL ok = [fm moveItemAtPath:fromPath toPath:toPath error:&error];
  if (!ok) {
    // 跨卷移动失败时回退到复制+删除
    error = nil;
    ok = [fm copyItemAtPath:fromPath toPath:toPath error:&error];
    if (ok) {
      [fm removeItemAtPath:fromPath error:nil];
    }
  }
  if (!ok) {
    [self reject:reject withError:error];
    return;
  }
  resolve([NSNull null]);
}

RCT_EXPORT_METHOD(rename:(NSString *)fromPath
                  name:(NSString *)name
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  NSString *parent = [fromPath stringByDeletingLastPathComponent];
  NSString *toPath = [parent stringByAppendingPathComponent:name];
  NSError *error = nil;
  BOOL ok = [[NSFileManager defaultManager] moveItemAtPath:fromPath toPath:toPath error:&error];
  if (!ok) {
    [self reject:reject withError:error];
    return;
  }
  resolve(@(YES));
}

#pragma mark - gzip / hash / storage

RCT_EXPORT_METHOD(gzipFile:(NSString *)fromPath
                  toPath:(NSString *)toPath
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  gzFile gz = gzopen([toPath UTF8String], "wb");
  if (!gz) {
    [self reject:reject withMessage:@"failed to create gzip file"];
    return;
  }
  NSFileHandle *handle = [NSFileHandle fileHandleForReadingAtPath:fromPath];
  if (!handle) {
    gzclose(gz);
    [self reject:reject withMessage:@"failed to open source file"];
    return;
  }
  uint8_t buffer[4096];
  BOOL failed = NO;
  while (YES) {
    NSData *chunk = [handle readDataOfLength:sizeof(buffer)];
    if (chunk.length == 0) break;
    if (gzwrite(gz, chunk.bytes, (unsigned)chunk.length) == 0) {
      failed = YES;
      break;
    }
  }
  [handle closeFile];
  gzclose(gz);
  if (failed) {
    [self reject:reject withMessage:@"failed to write gzip data"];
    return;
  }
  resolve([NSNull null]);
}

RCT_EXPORT_METHOD(unGzipFile:(NSString *)fromPath
                  toPath:(NSString *)toPath
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  gzFile gz = gzopen([fromPath UTF8String], "rb");
  if (!gz) {
    [self reject:reject withMessage:@"failed to open gzip file"];
    return;
  }
  NSString *parent = [toPath stringByDeletingLastPathComponent];
  [[NSFileManager defaultManager] createDirectoryAtPath:parent withIntermediateDirectories:YES attributes:nil error:nil];
  [[NSFileManager defaultManager] createFileAtPath:toPath contents:nil attributes:nil];
  NSFileHandle *handle = [NSFileHandle fileHandleForWritingAtPath:toPath];
  if (!handle) {
    gzclose(gz);
    [self reject:reject withMessage:@"failed to create output file"];
    return;
  }
  uint8_t buffer[4096];
  int len = 0;
  while ((len = gzread(gz, buffer, sizeof(buffer))) > 0) {
    [handle writeData:[NSData dataWithBytes:buffer length:(NSUInteger)len]];
  }
  BOOL finished = (len == 0 && gzeof(gz));
  [handle closeFile];
  gzclose(gz);
  if (!finished) {
    // gzread 出错（负数）或文件截断：删掉不完整的输出并报错，不能报成功
    [[NSFileManager defaultManager] removeItemAtPath:toPath error:nil];
    [self reject:reject withMessage:@"failed to unzip file"];
    return;
  }
  resolve([NSNull null]);
}

RCT_EXPORT_METHOD(gzipString:(NSString *)data
                  encoding:(NSString *)encoding
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  NSData *input = nil;
  if ([encoding isEqualToString:@"base64"]) {
    input = [[NSData alloc] initWithBase64EncodedString:data options:NSDataBase64DecodingIgnoreUnknownCharacters];
  } else {
    input = [data dataUsingEncoding:NSUTF8StringEncoding];
  }
  if (!input) {
    [self reject:reject withMessage:@"failed to encode data"];
    return;
  }
  NSData *gzipped = [self gzipData:input];
  if (!gzipped) {
    [self reject:reject withMessage:@"gzip failed"];
    return;
  }
  resolve([gzipped base64EncodedStringWithOptions:0]);
}

RCT_EXPORT_METHOD(unGzipString:(NSString *)data
                  encoding:(NSString *)encoding
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  NSData *input = [[NSData alloc] initWithBase64EncodedString:data options:NSDataBase64DecodingIgnoreUnknownCharacters];
  if (!input) {
    [self reject:reject withMessage:@"failed to decode base64 data"];
    return;
  }
  NSData *plain = [self unGzipData:input];
  if (!plain) {
    [self reject:reject withMessage:@"gunzip failed"];
    return;
  }
  if ([encoding isEqualToString:@"base64"]) {
    resolve([plain base64EncodedStringWithOptions:0]);
  } else {
    NSString *str = [[NSString alloc] initWithData:plain encoding:NSUTF8StringEncoding];
    resolve(str ?: @"");
  }
}

RCT_EXPORT_METHOD(hash:(NSString *)path
                  algorithm:(NSString *)algorithm
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  NSData *data = [NSData dataWithContentsOfFile:path options:NSDataReadingMappedIfSafe error:nil];
  if (!data) {
    [self reject:reject withMessage:@"failed to read file"];
    return;
  }
  NSString *hex = [self hexDigestForData:data algorithm:algorithm ?: @"md5"];
  if (!hex) {
    [self reject:reject withMessage:@"Invalid hash algorithm"];
    return;
  }
  resolve(hex);
}

RCT_EXPORT_METHOD(getExternalStoragePaths:(BOOL)isRemovable
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  if (isRemovable) {
    resolve(@[]);
    return;
  }
  NSArray *docs = NSSearchPathForDirectoriesInDomains(NSDocumentDirectory, NSUserDomainMask, YES);
  resolve(@[docs.firstObject ?: @""]);
}

RCT_EXPORT_METHOD(getAllExternalStoragePaths:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  NSArray *docs = NSSearchPathForDirectoriesInDomains(NSDocumentDirectory, NSUserDomainMask, YES);
  resolve(@[docs.firstObject ?: @""]);
}

RCT_EXPORT_METHOD(getPersistedUriPermissions:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  // iOS 没有 Android 的持久化 URI 权限概念，返回空数组
  resolve(@[]);
}

RCT_EXPORT_METHOD(releasePersistableUriPermission:(NSString *)uri)
{
  // iOS 上无操作
}

#pragma mark - Android 专属文件选择器（iOS 暂不支持）

RCT_EXPORT_METHOD(openDocumentTree:(BOOL)persist
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  [self reject:reject withMessage:@"openDocumentTree is not supported on iOS"];
}

RCT_EXPORT_METHOD(openDocument:(NSDictionary *)options
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  [self reject:reject withMessage:@"openDocument is not supported on iOS"];
}

@end


// ============================================================================
// LXRoutePickerManager — iOS 输出设备选择按钮（AVRoutePickerView）
// JS 侧：src/components/common/RoutePicker.tsx，requireNativeComponent('LXRoutePicker')
// 点按弹出系统选择框：扬声器 / 耳机 / AirPlay。不动播放链路。
// ============================================================================
// TrackPlayer 每次更新元数据时把底层 AVPlayer 发过来（Podfile 补丁），
// 保存弱引用，弹框呈现前绑给 AVRoutePickerView.player，
// 让系统知道这个输出框对应哪路播放，否则顶部显示「未在播放」。
static __weak AVPlayer *LXBoundAVPlayer = nil;
static BOOL LXPickerPlayerBound = NO;
// AirPlay 接收端与路由弹框头部读的是 AVPlayerItem.externalMetadata，
// 不是 MPNowPlayingInfo（传 Mac 只显示通用图标、无歌名封面即此因）。
// 把当前 Now Playing 的标题/歌手/封面同步进 externalMetadata。
// artist 字段实际是滚动歌词行、每行都变，故按「播放项+标题」去重，
// 同一首歌只写一次，避免反复 JPEG 编码封面。
static __weak AVPlayerItem *LXExternalMetaItem = nil;
static NSString *LXExternalMetaTitle = nil;
static AVMutableMetadataItem *LXMakeExternalMetaItem(NSString *identifier, id value, NSString *dataType) {
  AVMutableMetadataItem *item = [[AVMutableMetadataItem alloc] init];
  item.identifier = identifier;
  item.value = value;
  item.extendedLanguageTag = @"und";
  if (dataType.length > 0) item.dataType = dataType;
  return item;
}
static void LXApplyExternalMetadata(AVPlayer *player) {
  if (player == nil) return;
  player.allowsExternalPlayback = YES;
  if ([player respondsToSelector:@selector(setUsesExternalPlaybackWhileExternalScreenIsActive:)]) {
    player.usesExternalPlaybackWhileExternalScreenIsActive = YES;
  }
  AVPlayerItem *playerItem = player.currentItem;
  if (playerItem == nil) return;
  NSDictionary *info = [MPNowPlayingInfoCenter defaultCenter].nowPlayingInfo;
  NSString *title = [info[MPMediaItemPropertyTitle] isKindOfClass:[NSString class]] ? info[MPMediaItemPropertyTitle] : nil;
  if (title.length == 0) return;
  if (LXExternalMetaItem == playerItem && [LXExternalMetaTitle isEqualToString:title] &&
      playerItem.externalMetadata.count > 0) {
    return;
  }
  NSString *artist = [info[MPMediaItemPropertyArtist] isKindOfClass:[NSString class]] ? info[MPMediaItemPropertyArtist] : nil;
  NSMutableArray<AVMetadataItem *> *items = [NSMutableArray array];
  [items addObject:LXMakeExternalMetaItem(AVMetadataCommonIdentifierTitle, title, nil)];
  if (artist.length > 0) {
    [items addObject:LXMakeExternalMetaItem(AVMetadataCommonIdentifierArtist, artist, nil)];
  }
  MPMediaItemArtwork *artwork = [info[MPMediaItemPropertyArtwork] isKindOfClass:[MPMediaItemArtwork class]]
    ? info[MPMediaItemPropertyArtwork] : nil;
  if (artwork != nil) {
    UIImage *image = [artwork imageWithSize:CGSizeMake(512, 512)];
    NSData *jpeg = image != nil ? UIImageJPEGRepresentation(image, 0.85) : nil;
    if (jpeg.length > 0) {
      [items addObject:LXMakeExternalMetaItem(AVMetadataCommonIdentifierArtwork, jpeg,
                                              (NSString *)kCMMetadataBaseDataType_JPEG)];
    }
  }
  playerItem.externalMetadata = items;
  LXExternalMetaItem = playerItem;
  LXExternalMetaTitle = [title copy];
}
// MPNowPlayingSession（iOS 16+）：把播放器注册成系统正在播放会话，
// 自动发布由系统观察 AVPlayer 状态完成，静态元数据放 AVPlayerItem.nowPlayingInfo。
// 路由弹框头部与 AirPlay 接收端读的是这个会话，手动发 MPNowPlayingInfoCenter 不够。
// 注意：自动发布开启后官方要求不再用 nowPlayingInfoCenter，
// 与 SwiftAudioEx 手动发布可能冲突（锁屏歌词行可能停滞），真机验证；手动发布先不停。
static MPNowPlayingSession *LXNowPlayingSession = nil;
static __weak AVPlayer *LXSessionPlayer = nil;
static __weak AVPlayerItem *LXSessionMetaItem = nil;
static NSString *LXSessionMetaTitle = nil;
static void LXApplyNowPlayingSession(AVPlayer *player) {
  if (player == nil) return;
  if (@available(iOS 16.0, *)) {
    if (LXNowPlayingSession == nil || LXSessionPlayer != player) {
      LXNowPlayingSession = [[MPNowPlayingSession alloc] initWithPlayers:@[player]];
      LXNowPlayingSession.automaticallyPublishesNowPlayingInfo = YES;
      LXSessionPlayer = player;
      LXSessionMetaItem = nil;
      LXSessionMetaTitle = nil;
    }
    AVPlayerItem *playerItem = player.currentItem;
    if (playerItem == nil) return;
    NSDictionary *info = [MPNowPlayingInfoCenter defaultCenter].nowPlayingInfo;
    NSString *title = [info[MPMediaItemPropertyTitle] isKindOfClass:[NSString class]] ? info[MPMediaItemPropertyTitle] : nil;
    if (title.length == 0) return;
    if (LXSessionMetaItem == playerItem && [LXSessionMetaTitle isEqualToString:title] &&
        playerItem.nowPlayingInfo.count > 0) {
      return;
    }
    NSMutableDictionary *itemInfo = [NSMutableDictionary dictionary];
    itemInfo[MPMediaItemPropertyTitle] = title;
    NSString *artist = [info[MPMediaItemPropertyArtist] isKindOfClass:[NSString class]] ? info[MPMediaItemPropertyArtist] : nil;
    if (artist.length > 0) itemInfo[MPMediaItemPropertyArtist] = artist;
    MPMediaItemArtwork *artwork = [info[MPMediaItemPropertyArtwork] isKindOfClass:[MPMediaItemArtwork class]]
      ? info[MPMediaItemPropertyArtwork] : nil;
    if (artwork != nil) itemInfo[MPMediaItemPropertyArtwork] = artwork;
    NSNumber *duration = [info[MPMediaItemPropertyPlaybackDuration] isKindOfClass:[NSNumber class]]
      ? info[MPMediaItemPropertyPlaybackDuration] : nil;
    if (duration != nil) itemInfo[MPMediaItemPropertyPlaybackDuration] = duration;
    playerItem.nowPlayingInfo = itemInfo;
    LXSessionMetaItem = playerItem;
    LXSessionMetaTitle = [title copy];
  }
}
static void LXRegisterAVPlayerObserver(void) {
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    [[NSNotificationCenter defaultCenter] addObserverForName:@"LXTrackPlayerAVPlayer"
                                                      object:nil
                                                       queue:[NSOperationQueue mainQueue]
                                                  usingBlock:^(NSNotification *note) {
      if ([note.object isKindOfClass:[AVPlayer class]]) {
        LXBoundAVPlayer = (AVPlayer *)note.object;
        LXApplyExternalMetadata(LXBoundAVPlayer);
        LXApplyNowPlayingSession(LXBoundAVPlayer);
      }
    }];
  });
}
static void LXBindPickerPlayer(AVRoutePickerView *picker) {
  LXPickerPlayerBound = NO;
  AVPlayer *player = LXBoundAVPlayer;
  if (player == nil || picker == nil) return;
  player.allowsExternalPlayback = YES;
  // player 属性的可用版本未确认（部署目标 iOS 16），用 KVC 安全绑定，
  // 不支持的系统上静默跳过、不崩。
  if ([picker respondsToSelector:NSSelectorFromString(@"setPlayer:")]) {
    @try {
      [picker setValue:player forKey:@"player"];
      LXPickerPlayerBound = YES;
    } @catch (__unused NSException *exception) {
      LXPickerPlayerBound = NO;
    }
  }
}

@interface LXRoutePickerManager : RCTViewManager <AVRoutePickerViewDelegate>
@end

@implementation LXRoutePickerManager

RCT_EXPORT_MODULE()

- (UIView *)view
{
  // 长音频路由策略：让系统把本 app 认定为正在播放的 Now Playing 来源，
  // 否则输出选择弹框顶部显示「未在播放」。只设策略，不动播放链路。
  LXEnsureLongFormAudioSession();
  LXRegisterAVPlayerObserver();
  AVRoutePickerView *picker = [[AVRoutePickerView alloc] init];
  picker.delegate = self;
  picker.prioritizesVideoDevices = NO;
  picker.backgroundColor = [UIColor clearColor];
  LXBindPickerPlayer(picker);
  return picker;
}

static NSString *LXDiagReport = nil;
static NSString *LXBuildDiagReport(void) {
  NSMutableString *s = [NSMutableString stringWithString:@"LX DIAG\n"];
  MPNowPlayingInfoCenter *center = [MPNowPlayingInfoCenter defaultCenter];
  NSDictionary *info = center.nowPlayingInfo;
  [s appendFormat:@"infoNil=%d keys=%lu\n", info==nil, (unsigned long)info.count];
  for (NSString *k in [info.allKeys sortedArrayUsingSelector:@selector(compare:)]) {
    id v = info[k];
    if ([v isKindOfClass:[MPMediaItemArtwork class]]) v = @"<artwork>";
    [s appendFormat:@"%@=%@\n", k, v];
  }
  [s appendFormat:@"playbackState=%ld\n", (long)center.playbackState];
  AVAudioSession *a = [AVAudioSession sharedInstance];
  [s appendFormat:@"category=%@ mode=%@ policy=%ld options=%lu\n", a.category, a.mode, (long)a.routeSharingPolicy, (unsigned long)a.categoryOptions];
  [s appendFormat:@"otherAudio=%d secondary=%d route=%@\n", a.isOtherAudioPlaying, a.secondaryAudioShouldBeSilencedHint, a.currentRoute.outputs.firstObject.portType];
  MPRemoteCommandCenter *c = [MPRemoteCommandCenter sharedCommandCenter];
  [s appendFormat:@"cmd play=%d pause=%d toggle=%d next=%d prev=%d seek=%d\n", c.playCommand.enabled, c.pauseCommand.enabled, c.togglePlayPauseCommand.enabled, c.nextTrackCommand.enabled, c.previousTrackCommand.enabled, c.changePlaybackPositionCommand.enabled];
  [s appendFormat:@"playerBound=%d playerRate=%g allowsExternal=%d\n", LXPickerPlayerBound, LXBoundAVPlayer.rate, LXBoundAVPlayer.allowsExternalPlayback];
  [s appendFormat:@"externalMeta=%lu\n", (unsigned long)LXBoundAVPlayer.currentItem.externalMetadata.count];
  NSUInteger itemInfoCount = 0;
  if (@available(iOS 16.0, *)) itemInfoCount = LXBoundAVPlayer.currentItem.nowPlayingInfo.count;
  [s appendFormat:@"session=%d itemInfo=%lu\n", LXNowPlayingSession != nil, (unsigned long)itemInfoCount];
  [s appendFormat:@"ios=%@\n", UIDevice.currentDevice.systemVersion];
  return s;
}
- (void)routePickerViewWillBeginPresentingRoutes:(AVRoutePickerView *)routePickerView
{
  // 呈现前先绑播放器（此时元数据通知早已把 AVPlayer 发过来），
  // 再抓诊断，报告里的 playerBound 才反映本次绑定结果。
  LXRegisterAVPlayerObserver();
  LXBindPickerPlayer(routePickerView);
  LXApplyExternalMetadata(LXBoundAVPlayer);
  LXApplyNowPlayingSession(LXBoundAVPlayer);
  LXDiagReport = LXBuildDiagReport();
  // 弹框呈现前最后一刻重申：策略 + Now Playing 播放状态。
  // 真正写 nowPlayingInfo 的是 TrackPlayer 的 controller，它不设 playbackState，
  // 系统因此把弹框顶部判成「未在播放」。按现有 info 的速率补状态，不改内容。
  LXEnsureLongFormAudioSession();
  if (@available(iOS 13.0, *)) {
    MPNowPlayingInfoCenter *center = [MPNowPlayingInfoCenter defaultCenter];
    NSDictionary *info = center.nowPlayingInfo;
    NSString *title = [info[MPMediaItemPropertyTitle] isKindOfClass:[NSString class]] ? info[MPMediaItemPropertyTitle] : nil;
    if (title.length > 0) {
      NSNumber *rate = [info[MPNowPlayingInfoPropertyPlaybackRate] isKindOfClass:[NSNumber class]] ? info[MPNowPlayingInfoPropertyPlaybackRate] : nil;
      // 呈现前重新发布一遍 info 再设状态，并确保会话激活、远程命令可用，
      // 让系统把本 app 认作当前 Now Playing 来源。
      [[AVAudioSession sharedInstance] setActive:YES error:nil];
      center.nowPlayingInfo = info;
      center.playbackState = (rate != nil && rate.doubleValue > 0)
        ? MPNowPlayingPlaybackStatePlaying
        : MPNowPlayingPlaybackStatePaused;
      MPRemoteCommandCenter *commandCenter = [MPRemoteCommandCenter sharedCommandCenter];
      commandCenter.playCommand.enabled = YES;
      commandCenter.pauseCommand.enabled = YES;
      commandCenter.togglePlayPauseCommand.enabled = YES;
    }
  }
}

- (void)routePickerViewDidEndPresentingRoutes:(AVRoutePickerView *)routePickerView
{
  if (!LXDiagReport) return;
  [UIPasteboard generalPasteboard].string = LXDiagReport;
  UIAlertController *alert = [UIAlertController alertControllerWithTitle:@"诊断（已复制）" message:LXDiagReport preferredStyle:UIAlertControllerStyleAlert];
  [alert addAction:[UIAlertAction actionWithTitle:@"好" style:UIAlertActionStyleDefault handler:nil]];
  UIViewController *vc = UIApplication.sharedApplication.keyWindow.rootViewController;
  while (vc.presentedViewController) vc = vc.presentedViewController;
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(0.5 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
    [vc presentViewController:alert animated:YES completion:nil];
  });
}
RCT_CUSTOM_VIEW_PROPERTY(tintColor, UIColor, AVRoutePickerView)
{
  view.tintColor = json ? [RCTConvert UIColor:json] : nil;
}

RCT_CUSTOM_VIEW_PROPERTY(activeTintColor, UIColor, AVRoutePickerView)
{
  view.activeTintColor = json ? [RCTConvert UIColor:json] : nil;
}

@end
