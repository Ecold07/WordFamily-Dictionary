#import <Foundation/Foundation.h>
int main(){@autoreleasepool{
 NSString *raw=[[NSString alloc]initWithData:[[NSFileHandle fileHandleWithStandardInput] readDataToEndOfFile] encoding:NSUTF8StringEncoding];
 NSString *str=[raw stringByApplyingTransform:@"Traditional-Simplified" reverse:NO];if(!str)return 1;
 [[NSFileHandle fileHandleWithStandardOutput]writeData:[str dataUsingEncoding:NSUTF8StringEncoding]];
}return 0;}
