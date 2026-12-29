#import <Foundation/Foundation.h>
#import <CoreServices/CoreServices.h>
extern CFSetRef DCSCopyAvailableDictionaries(void);
extern CFStringRef DCSDictionaryGetIdentifier(DCSDictionaryRef);
extern CFStringRef DCSDictionaryGetName(DCSDictionaryRef);
extern CFURLRef DCSDictionaryGetURL(DCSDictionaryRef);
extern DCSDictionaryRef DCSDictionaryCreate(CFAllocatorRef,CFURLRef);
extern CFArrayRef DCSCopyRecordsForSearchString(DCSDictionaryRef,CFStringRef,long,long);
extern CFStringRef DCSRecordGetHeadword(CFTypeRef);
extern CFStringRef DCSRecordCopyDefinition(CFTypeRef,long);
int main(int argc,char**argv){ @autoreleasepool {
 DCSDictionaryRef d=NULL;
 if (argc<2)return 1;
 if(argv[1][0]=='@'){
  for(id obj in (NSSet*)DCSCopyAvailableDictionaries()){
   DCSDictionaryRef v=(DCSDictionaryRef)obj;
   if([(NSString*)DCSDictionaryGetIdentifier(v) isEqualToString:@(argv[1]+1)]){d=v;break;}
  }
 }else d=DCSDictionaryCreate(NULL,(CFURLRef)[NSURL fileURLWithPath:@(argv[1]) isDirectory:YES]);
 if(!d)return 2;
 fprintf(stderr,"%s %s\n",[(NSString*)DCSDictionaryGetName(d) UTF8String], [[(NSURL*)DCSDictionaryGetURL(d) path] UTF8String]);
 for(int i=2;i<argc;i++){@autoreleasepool{
  NSString *word=@(argv[i]); NSMutableArray *rows=[NSMutableArray array];
  NSArray *a=(NSArray*)DCSCopyRecordsForSearchString(d,(CFStringRef)word,0,32);
  for(id r in a){NSString *t=(NSString*)DCSRecordCopyDefinition((CFTypeRef)r,0);[rows addObject:@[(NSString*)DCSRecordGetHeadword((CFTypeRef)r)?:@"", t?:@""]];[t release];}
  [a release];NSData *json=[NSJSONSerialization dataWithJSONObject:@[word,rows] options:0 error:nil];
  fwrite(json.bytes,1,json.length,stdout);puts("");fflush(stdout);
 }}
 return 0;
}}
